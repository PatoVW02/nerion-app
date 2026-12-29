use std::collections::HashSet;
use std::env;
use std::fs::{self, Metadata};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::MetadataExt;

#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;
#[cfg(windows)]
use std::os::windows::io::AsRawHandle;
#[cfg(windows)]
use windows_sys::Win32::Foundation::GetLastError;
#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::{
    GetCompressedFileSizeW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
};
#[cfg(windows)]
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, SetPriorityClass, BELOW_NORMAL_PRIORITY_CLASS, IDLE_PRIORITY_CLASS,
};

#[cfg(target_os = "macos")]
mod bulk;

const PROTOCOL_VERSION: u8 = 1;

#[cfg(target_os = "macos")]
#[link(name = "CoreServices", kind = "framework")]
unsafe extern "C" {
    fn FSEventsGetCurrentEventId() -> u64;
}

#[cfg(target_os = "macos")]
fn current_journal_id() -> Option<u64> {
    Some(unsafe { FSEventsGetCurrentEventId() })
}

#[cfg(not(target_os = "macos"))]
fn current_journal_id() -> Option<u64> {
    None
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ScanProfile {
    Interactive,
    Background,
}

impl ScanProfile {
    fn parse(value: Option<&str>) -> Self {
        match value {
            Some("background") => Self::Background,
            _ => Self::Interactive,
        }
    }

    fn yield_policy(self) -> (u64, Duration) {
        match self {
            // The Mac app runs this single worker at utility QoS with disk
            // throttling. Flush promptly and let the pipe apply backpressure.
            // Even a 1 ms timer can be coalesced thousands of times per scan.
            Self::Interactive if cfg!(target_os = "macos") => (512, Duration::ZERO),
            Self::Interactive => (512, Duration::from_millis(1)),
            Self::Background => (64, Duration::from_millis(2)),
        }
    }
}

#[cfg(windows)]
fn apply_process_priority(profile: ScanProfile) {
    let priority = match profile {
        ScanProfile::Interactive => BELOW_NORMAL_PRIORITY_CLASS,
        ScanProfile::Background => IDLE_PRIORITY_CLASS,
    };
    unsafe {
        SetPriorityClass(GetCurrentProcess(), priority);
    }
}

#[cfg(not(windows))]
fn apply_process_priority(_profile: ScanProfile) {}

struct ScanContext<W: Write> {
    scan_id: String,
    root_id: String,
    mirrors: HashSet<PathBuf>,
    writer: W,
    batch: Option<EntryBatch>,
    seen_hardlinks: HashSet<(u64, u64)>,
    entry_count: u64,
    issue_count: u64,
    profile: ScanProfile,
    journal_id: Option<u64>,
}

fn json_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            c if c.is_control() => {
                use std::fmt::Write as _;
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(unix)]
fn file_identity(_path: &Path, metadata: &Metadata) -> (Option<u64>, Option<u64>) {
    // Single-link files cannot occur twice during an ordinary tree walk.
    // Keep the first identity of *every* real link, including cross-root pairs.
    if metadata.nlink() <= 1 {
        return (None, None);
    }
    (Some(metadata.dev()), Some(metadata.ino()))
}

#[cfg(windows)]
fn file_identity(path: &Path, _metadata: &Metadata) -> (Option<u64>, Option<u64>) {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(_) => return (None, None),
    };
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let succeeded =
        unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) } != 0;
    if !succeeded || info.nNumberOfLinks <= 1 {
        return (None, None);
    }
    let index = ((info.nFileIndexHigh as u64) << 32) | info.nFileIndexLow as u64;
    (Some(info.dwVolumeSerialNumber as u64), Some(index))
}

#[cfg(not(any(unix, windows)))]
fn file_identity(_path: &Path, _metadata: &Metadata) -> (Option<u64>, Option<u64>) {
    (None, None)
}

#[cfg(unix)]
fn allocated_size(_path: &Path, metadata: &Metadata) -> u64 {
    metadata.blocks().saturating_mul(512)
}

#[cfg(windows)]
fn allocated_size(path: &Path, metadata: &Metadata) -> u64 {
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut high = 0u32;
    let low = unsafe { GetCompressedFileSizeW(wide.as_ptr(), &mut high) };
    if low == u32::MAX && unsafe { GetLastError() } != 0 {
        metadata.len()
    } else {
        ((high as u64) << 32) | low as u64
    }
}

#[cfg(not(any(unix, windows)))]
fn allocated_size(_path: &Path, metadata: &Metadata) -> u64 {
    metadata.len()
}

#[cfg(target_os = "macos")]
fn volume_mirrors(root: &Path) -> HashSet<PathBuf> {
    let mut mirrors = HashSet::new();
    // A full macOS walk can reach a Data volume firmlink twice. Suppress
    // only a verified duplicate with an accessible canonical counterpart.
    // Narrow scans of Data, and folders unique to Data, must remain visible.
    if root != Path::new("/") {
        return mirrors;
    }
    if let Ok(table) = fs::read_to_string("/usr/share/firmlinks") {
        for line in table.lines() {
            let Some((canonical, relative)) = line.split_once('\t') else {
                continue;
            };
            let relative = relative.trim();
            if !canonical.starts_with('/')
                || relative.is_empty()
                || Path::new(relative).is_absolute()
            {
                continue;
            }
            let mirror = Path::new("/System/Volumes/Data").join(relative);
            if let (Ok(a), Ok(b)) = (
                fs::symlink_metadata(canonical),
                fs::symlink_metadata(&mirror),
            ) {
                if a.is_dir()
                    && b.is_dir()
                    && a.dev() == b.dev()
                    && a.ino() == b.ino()
                    && fs::read_dir(canonical).is_ok()
                {
                    mirrors.insert(mirror);
                }
            }
        }
    }
    mirrors
}

#[cfg(not(target_os = "macos"))]
fn volume_mirrors(_root: &Path) -> HashSet<PathBuf> {
    HashSet::new()
}

fn option_number(value: Option<u64>) -> std::borrow::Cow<'static, str> {
    match value {
        Some(v) => format!("\"{}\"", v).into(),
        None => "null".into(),
    }
}

// The desktop app opts into short, self-contained packets. Keep the
// single-event protocol for older clients, background jobs and diagnostics.
#[derive(Default)]
struct EntryBatch {
    rows: String,
    prefix: String,
    count: usize,
}

impl EntryBatch {
    fn string(&mut self, value: &str) {
        if value.bytes().any(|b| b < 32 || b == b'"' || b == b'\\') {
            self.rows.push_str(&json_string(value));
        } else {
            self.rows.push('"');
            self.rows.push_str(value);
            self.rows.push('"');
        }
    }

    fn append(
        &mut self,
        path: &str,
        bytes: u64,
        directory: bool,
        identity: (Option<u64>, Option<u64>),
        duplicate: bool,
        details: (u64, bool),
    ) {
        use std::fmt::Write;
        let (latest, locked) = details;
        let (prefix, name) = path.split_at(path.rfind('/').map_or(0, |pos| pos + 1));
        if self.count != 0 {
            self.rows.push(',');
        }
        self.rows.push('[');
        if self.count != 0 && prefix == self.prefix {
            self.rows.push_str("null");
        } else {
            self.string(prefix);
            self.prefix.clear();
            self.prefix.push_str(prefix);
        }
        self.rows.push(',');
        self.string(name);
        let flags = u8::from(directory) | (u8::from(duplicate) << 1) | (u8::from(locked) << 2);
        let _ = write!(self.rows, ",{bytes},{flags}");
        if directory {
            let _ = write!(self.rows, ",{latest}");
        } else if let (Some(device), Some(inode)) = identity {
            let _ = write!(self.rows, ",\"{device}\",\"{inode}\"");
        }
        self.rows.push(']');
        self.count += 1;
    }
}

impl<W: Write> ScanContext<W> {
    fn flush_batch(&mut self) {
        let Some(batch) = self.batch.as_mut() else {
            return;
        };
        if batch.count == 0 {
            return;
        }
        let _ = writeln!(
            self.writer,
            "{{\"protocolVersion\":{},\"event\":\"entries\",\"scanId\":{},\"rootId\":{},\"rows\":[{}]}}",
            PROTOCOL_VERSION, self.scan_id, self.root_id, batch.rows,
        );
        batch.rows.clear();
        batch.count = 0;
    }

    fn write_entry(
        &mut self,
        full_path: &str,
        allocated_bytes: u64,
        is_dir: bool,
        (device, inode): (Option<u64>, Option<u64>),
        hardlink_duplicate: bool,
        (latest_change, locked): (u64, bool),
    ) {
        if let Some(batch) = &mut self.batch {
            batch.append(
                full_path,
                allocated_bytes,
                is_dir,
                (device, inode),
                hardlink_duplicate,
                (latest_change, locked),
            );
            if batch.count >= 256 || batch.rows.len() >= 64 * 1024 {
                self.flush_batch();
            }
        } else {
            let _ = writeln!(
                self.writer,
                "{{\"protocolVersion\":{},\"event\":\"entry\",\"scanId\":{},\"rootId\":{},\"path\":{},\"allocatedBytes\":{},\"isDir\":{},\"device\":{},\"inode\":{},\"hardlinkDuplicate\":{}{}{}}}",
                PROTOCOL_VERSION,
                self.scan_id,
                self.root_id,
                json_string(full_path),
                allocated_bytes,
                is_dir,
                option_number(device),
                option_number(inode),
                hardlink_duplicate,
                if is_dir { format!(",\"latestChange\":{}", latest_change) } else { String::new() },
                if locked { ",\"locked\":true" } else { "" },
            );
        }
        self.entry_count += 1;
        let (yield_every, duration) = self.profile.yield_policy();
        if self.entry_count.is_multiple_of(yield_every) {
            self.flush_batch();
            let _ = self.writer.flush();
            if !duration.is_zero() {
                thread::sleep(duration);
            }
        }
    }

    fn write_issue(&mut self, valid_path: &str, code: &str, message: &str) {
        self.flush_batch();
        let line = format!(
            "{{\"protocolVersion\":{},\"event\":\"issue\",\"scanId\":{},\"rootId\":{},\"issue\":{{\"path\":{},\"code\":{},\"message\":{}}}}}",
            PROTOCOL_VERSION,
            self.scan_id,
            self.root_id,
            json_string(valid_path),
            json_string(code),
            json_string(message),
        );
        let _ = writeln!(self.writer, "{}", line);
        self.issue_count += 1;
    }

    fn write_summary(&mut self, latest_change: u64) {
        self.flush_batch();
        let complete = self.issue_count == 0;
        let journal_id = self
            .journal_id
            .map(|value| json_string(&value.to_string()))
            .unwrap_or_else(|| "null".to_string());
        let line = format!(
            "{{\"protocolVersion\":{},\"event\":\"summary\",\"scanId\":{},\"rootId\":{},\"complete\":{},\"cancelled\":false,\"entryCount\":{},\"issueCount\":{},\"rootsCompleted\":1,\"rootsRequested\":1,\"fatalError\":null,\"journalId\":{},\"latestChange\":{}}}",
            PROTOCOL_VERSION,
            self.scan_id,
            self.root_id,
            complete,
            self.entry_count,
            self.issue_count,
            journal_id,
            latest_change,
        );
        let _ = writeln!(self.writer, "{}", line);
        let _ = self.writer.flush();
    }
}

fn issue_code(error: &io::Error) -> &'static str {
    match error.kind() {
        io::ErrorKind::PermissionDenied => "permission-denied",
        io::ErrorKind::NotFound => "not-found",
        _ => "io-error",
    }
}

fn protocol_path<'p, W: Write>(
    path: &'p Path,
    nearest_valid_path: &str,
    context: &mut ScanContext<W>,
    message: &str,
) -> Option<&'p str> {
    match path.to_str() {
        Some(value) => Some(value),
        None => {
            context.write_issue(nearest_valid_path, "non_utf8_path", message);
            None
        }
    }
}

// Seconds since the epoch, with zero reserved for missing evidence. Accumulate
// during the existing walk so project grouping needs no additional file reads.
fn modified_seconds(metadata: &Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |age| age.as_secs())
}

// These trees expose live handles or files on another device. During a
// broader scan keep a locked boundary in the map instead of counting them
// as local storage. An explicit scan root is still checked as requested.
#[cfg(target_os = "macos")]
fn virtual_directory(path: &str) -> bool {
    if path == "/dev/fd" {
        return true;
    }
    if !path.ends_with("/CoreDevice/DeviceFS") {
        return false;
    }
    let canonical = path.strip_prefix("/System/Volumes/Data").unwrap_or(path);
    matches!(canonical.strip_prefix("/Users/").and_then(|s| s.split_once('/')),
        Some((owner, "Library/Developer/CoreDevice/DeviceFS")) if !owner.is_empty())
}

fn combine_changes(previous: u64, next: u64) -> u64 {
    if previous == 0 || next == 0 {
        0
    } else {
        previous.max(next)
    }
}

// Only single-link regular files can use the directory listing alone.
// Every other entry still takes the ordinary no-follow metadata path.
#[derive(Debug, PartialEq)]
struct SingleFile {
    allocated: u64,
    modified: u64,
    locked: bool,
}

type Child = (PathBuf, Option<SingleFile>);
type Children<'a> = Box<dyn Iterator<Item = io::Result<Child>> + 'a>;

fn children(path: &Path, _profile: ScanProfile) -> io::Result<Children<'_>> {
    #[cfg(target_os = "macos")]
    if _profile == ScanProfile::Interactive {
        if let Some(entries) = bulk::Entries::open(path)? {
            return Ok(Box::new(entries));
        }
    }
    let entries = fs::read_dir(path)?;
    Ok(Box::new(entries.map(|entry| entry.map(|e| (e.path(), None)))))
}

// A busy filesystem or interrupted syscall can clear on the next attempt.
// Retry only before processing a result. Never replay a partially read folder.
#[inline]
fn retry_read<T>(mut read: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    match read() {
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock | io::ErrorKind::ResourceBusy
            ) =>
        {
            thread::yield_now();
            read()
        }
        result => result,
    }
}

fn walk_dir<W: Write>(
    path: &Path,
    valid_path: &str,
    own_metadata: &Metadata,
    context: &mut ScanContext<W>,
) -> (u64, u64) {
    // The caller already checked the native path, type and symlink metadata.
    let mut total = allocated_size(path, own_metadata);
    let mut latest = modified_seconds(own_metadata);
    let initial_issues = context.issue_count;

    let mut retry = false;
    let entries = match retry_read(|| {
        if retry {
            let current = fs::symlink_metadata(path)?;
            if !current.is_dir() {
                return Err(io::ErrorKind::NotADirectory.into());
            }
            #[cfg(unix)]
            if (current.dev(), current.ino()) != (own_metadata.dev(), own_metadata.ino()) {
                return Err(io::Error::other("Folder changed during the scan"));
            }
        }
        retry = true;
        children(path, context.profile)
    }) {
        Ok(entries) => entries,
        Err(error) => {
            context.write_issue(valid_path, issue_code(&error), &error.to_string());
            return (total, 0);
        }
    };

    for entry_result in entries {
        let (child_path, single_file) = match entry_result {
            Ok(entry) => entry,
            Err(error) => {
                context.write_issue(valid_path, issue_code(&error), &error.to_string());
                continue;
            }
        };

        // Report against the nearest representable parent. Never emit a
        // replacement-character path that could identify a different file when
        // sent back for deletion.
        let child_path_string = match protocol_path(
            &child_path,
            valid_path,
            context,
            "Skipped an entry whose name is not valid UTF-8 and cannot be represented safely.",
        ) {
            Some(value) => value,
            None => continue,
        };
        if !context.mirrors.is_empty()
            && child_path_string.starts_with("/System/Volumes/Data/")
            && context.mirrors.contains(&child_path)
        {
            continue;
        }
        if let Some(file) = single_file {
            latest = combine_changes(latest, file.modified);
            total = total.saturating_add(file.allocated);
            context.write_entry(
                child_path_string,
                file.allocated,
                false,
                (None, None),
                false,
                (0, file.locked),
            );
            continue;
        }
        let metadata = match retry_read(|| fs::symlink_metadata(&child_path)) {
            Ok(metadata) => metadata,
            Err(error) => {
                context.write_issue(child_path_string, issue_code(&error), &error.to_string());
                continue;
            }
        };

        let file_type = metadata.file_type();
        if !metadata.is_dir() {
            latest = combine_changes(latest, modified_seconds(&metadata));
        }
        if file_type.is_symlink() {
            continue;
        }

        if metadata.is_dir() {
            #[cfg(target_os = "macos")]
            if virtual_directory(child_path_string) {
                context.write_entry(child_path_string, 0, true, (None, None), false, (0, true));
                latest = 0;
                continue;
            }
            let (dir_size, changed) = walk_dir(&child_path, child_path_string, &metadata, context);
            latest = combine_changes(latest, changed);
            total = total.saturating_add(dir_size);
            context.write_entry(
                child_path_string,
                dir_size,
                true,
                (None, None),
                false,
                (changed, removal_locked(&metadata)),
            );
        } else if metadata.is_file() {
            let (device, inode) = file_identity(&child_path, &metadata);
            let identity = device.zip(inode);
            let duplicate = identity
                .map(|value| !context.seen_hardlinks.insert(value))
                .unwrap_or(false);
            let size = if duplicate {
                0
            } else {
                allocated_size(&child_path, &metadata)
            };
            total = total.saturating_add(size);
            context.write_entry(
                child_path_string,
                size,
                false,
                (device, inode),
                duplicate,
                (0, removal_locked(&metadata)),
            );
        }
    }

    (
        total,
        if context.issue_count == initial_issues {
            latest
        } else {
            0
        },
    )
}

// Darwin's immutable, append-only, restricted, nounlink and firmlink flags.
// Reading a file (even with Full Disk Access) conveys no removal permission.
#[cfg(target_os = "macos")]
fn removal_locked(meta: &Metadata) -> bool {
    use std::os::macos::fs::MetadataExt as MacMetadataExt;
    flags_locked(meta.st_flags())
}

#[cfg(target_os = "macos")]
fn flags_locked(flags: u32) -> bool {
    const DENY_FLAGS: u32 = 0x0000_0006 | 0x001e_0000 | 0x0080_0000;
    flags & DENY_FLAGS != 0
}

#[cfg(not(target_os = "macos"))]
fn removal_locked(_: &Metadata) -> bool {
    false
}

// Read-only final check. Never descend through links, mounted filesystems
// or directories that could not be inspected. No paths are printed.
#[cfg(target_os = "macos")]
fn check_removal(path: &Path, recursive: bool) -> io::Result<bool> {
    let Some(parent) = path.parent() else {
        return Ok(false);
    };
    // A mount's no-unlink flag protects that directory itself. It does
    // not make every normal file under /Users immutable.
    use std::os::macos::fs::MetadataExt as MacMetadataExt;
    for ancestor in parent.ancestors() {
        if fs::metadata(ancestor)?.st_flags() & 0x000e_0006 != 0 {
            return Ok(false);
        }
    }
    let parent_info = fs::metadata(parent)?;
    let mut pending = vec![path.to_owned()];
    while let Some(current) = pending.pop() {
        let info = fs::symlink_metadata(&current)?;
        if info.dev() != parent_info.dev() || removal_locked(&info) || current.to_str().is_none() {
            return Ok(false);
        }
        if info.is_dir() {
            if recursive {
                for child in fs::read_dir(&current)? {
                    pending.push(child?.path());
                }
            }
        } else if !info.is_file() && !info.is_symlink() {
            return Ok(false);
        }
    }
    Ok(true)
}

fn main() {
    let mut args = env::args_os().skip(1);
    let target = match args.next() {
        Some(path) => PathBuf::from(path),
        None => {
            eprintln!("Usage: scanner-bin <path> [scan-id] [root-id]");
            std::process::exit(1);
        }
    };
    #[cfg(target_os = "macos")]
    if target == Path::new("--check-scan-access") {
        // Test the same access boundary as the app without disclosing any names.
        let status = match fs::read_dir("/Library/Application Support/com.apple.TCC")
            .and_then(|mut entries| entries.next().transpose())
        {
            Ok(_) => "available",
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied => "restricted",
            Err(_) => "unknown",
        };
        println!("{status}");
        return;
    }
    #[cfg(target_os = "macos")]
    if target == Path::new("--check-cleanup") || target == Path::new("--check-items") {
        let recursive = target == Path::new("--check-cleanup");
        for arg in args {
            let result = match check_removal(Path::new(&arg), recursive) {
                Ok(true) => "clear",
                Ok(false) => "protected",
                Err(_) => "unchecked",
            };
            println!("{result}");
        }
        return;
    }
    let scan_id = args
        .next()
        .and_then(|value| value.into_string().ok())
        .unwrap_or_else(|| "legacy-scan".to_string());
    let root_id = args
        .next()
        .and_then(|value| value.into_string().ok())
        .unwrap_or_else(|| "root-0".to_string());
    let profile = ScanProfile::parse(args.next().as_deref().and_then(|value| value.to_str()));
    let compact = cfg!(target_os = "macos")
        && profile == ScanProfile::Interactive
        && args.next().as_deref() == Some(std::ffi::OsStr::new("--compact-v1"));
    apply_process_priority(profile);

    // Capture the journal cursor before traversal. FSEvents can then replay
    // every mutation that raced with the scan instead of trusting a mixed
    // point-in-time result.
    let journal_id = current_journal_id();
    let stdout = io::stdout();
    let mut context = ScanContext {
        scan_id: json_string(&scan_id),
        root_id: json_string(&root_id),
        mirrors: volume_mirrors(&target),
        batch: compact.then(EntryBatch::default),
        writer: io::BufWriter::with_capacity(64 * 1024, stdout.lock()),
        seen_hardlinks: HashSet::new(),
        entry_count: 0,
        issue_count: 0,
        profile,
        journal_id,
    };

    let Some(target_str) = target.to_str() else {
        let nearest_valid = target.parent().and_then(Path::to_str).unwrap_or(".");
        context.write_issue(
            nearest_valid,
            "non_utf8_path",
            "The scan root is not valid UTF-8 and cannot be represented safely.",
        );
        context.write_summary(0);
        return;
    };

    let metadata = match retry_read(|| fs::symlink_metadata(&target)) {
        Ok(metadata) => metadata,
        Err(error) => {
            eprintln!("Could not access scan root: {}", error);
            std::process::exit(2);
        }
    };

    if !metadata.is_dir() {
        eprintln!("Scan root is not a directory");
        std::process::exit(2);
    }

    let (_, latest_change) = walk_dir(&target, target_str, &metadata, &mut context);
    context.write_summary(latest_change);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retries_transient_reads_once_and_respects_denials() {
        use io::ErrorKind::*;
        for kind in [Interrupted, WouldBlock, ResourceBusy, PermissionDenied, NotFound, InvalidData] {
            let mut calls = 0;
            let result = retry_read(|| {
                calls += 1;
                if calls == 1 { Err(kind.into()) } else { Ok(42) }
            });
            let transient = matches!(kind, Interrupted | WouldBlock | ResourceBusy);
            assert_eq!(calls, if transient { 2 } else { 1 });
            assert_eq!(result.is_ok(), transient);
        }
        let mut calls = 0;
        let result: io::Result<()> = retry_read(|| {
            calls += 1;
            Err(WouldBlock.into())
        });
        assert_eq!(result.unwrap_err().kind(), WouldBlock);
        assert_eq!(calls, 2);
    }

    #[test]
    fn packets_share_only_consecutive_prefixes_and_keep_lossless_metadata() {
        let mut batch = EntryBatch::default();
        batch.append("/a/ñ", 4096, false, (None, None), false, (0, false));
        batch.append("/a/folder", 8192, true, (None, None), false, (77, true));
        batch.append(
            "/b/link",
            0,
            false,
            (Some(4), Some(u64::MAX)),
            true,
            (0, false),
        );
        assert_eq!(
            batch.rows,
            r#"["/a/","ñ",4096,0],[null,"folder",8192,5,77],["/b/","link",0,2,"4","18446744073709551615"]"#
        );
        batch.rows.clear();
        batch.count = 0;
        batch.append("/b/a\n\\b", 10, false, (None, None), false, (0, false));
        assert_eq!(batch.rows, r#"["/b/","a\n\\b",10,0]"#);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn only_skip_virtual_system_directories() {
        assert!(virtual_directory("/dev/fd"));
        assert!(virtual_directory("/Users/Sample/Library/Developer/CoreDevice/DeviceFS"));
        assert!(virtual_directory("/System/Volumes/Data/Users/Sample/Library/Developer/CoreDevice/DeviceFS"));
        for ordinary in [
            "/dev/fd-backup", "/Users/Sample/dev/fd",
            "/Users/Sample/Library/Developer/CoreDevice/DeviceFS-backup",
            "/Users/Sample/source/Library/Developer/CoreDevice/DeviceFS",
            "/Users/Sample/Library/Developer/CoreSimulator/Devices",
        ] {
            assert!(!virtual_directory(ordinary));
        }
    }

    #[test]
    fn json_string_escapes_arbitrary_file_name_characters() {
        assert_eq!(
            json_string("tab\tline\n\"quoted\"\\path"),
            "\"tab\\tline\\n\\\"quoted\\\"\\\\path\""
        );
    }

    #[test]
    fn hard_links_share_the_same_file_identity() {
        let root = env::temp_dir().join(format!("nerion-scanner-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create fixture directory");
        let original = root.join("original");
        let linked = root.join("linked");
        fs::write(&original, b"scanner fixture").expect("write fixture");
        assert_eq!(
            file_identity(&original, &fs::metadata(&original).unwrap()),
            (None, None)
        );
        fs::hard_link(&original, &linked).expect("create hard link");

        let original_identity = file_identity(
            &original,
            &fs::metadata(&original).expect("original metadata"),
        );
        let linked_identity =
            file_identity(&linked, &fs::metadata(&linked).expect("linked metadata"));
        #[cfg(any(unix, windows))]
        assert!(original_identity.0.is_some() && original_identity.1.is_some());
        assert_eq!(original_identity, linked_identity);

        fs::remove_dir_all(&root).expect("remove fixture directory");
    }

    #[cfg(unix)]
    #[test]
    fn invalid_utf8_path_is_reported_at_its_valid_parent_and_never_serialized_lossily() {
        use std::ffi::OsString;
        use std::os::unix::ffi::OsStringExt;

        let root = env::temp_dir().join("nerion-scanner-valid-parent");
        let valid_path = root.join("valid-unicode-ñ.txt");
        let invalid_name =
            OsString::from_vec(vec![b'i', b'n', b'v', b'a', b'l', b'i', b'd', b'-', 0xff]);
        let invalid_path = root.join(invalid_name);

        let mut context = ScanContext {
            scan_id: json_string("invalid-utf8-scan"),
            root_id: json_string("root-fixture"),
            mirrors: HashSet::new(),
            writer: Vec::<u8>::new(),
            batch: None,
            seen_hardlinks: HashSet::new(),
            entry_count: 0,
            issue_count: 0,
            profile: ScanProfile::Interactive,
            journal_id: None,
        };
        let root_path = root.to_str().expect("valid root path");

        let rejected = protocol_path(
            &invalid_path,
            root_path,
            &mut context,
            "Skipped an entry whose name is not valid UTF-8 and cannot be represented safely.",
        );
        assert!(
            rejected.is_none(),
            "invalid bytes must not become an actionable path"
        );

        let preserved = protocol_path(&valid_path, root_path, &mut context, "unreachable");
        assert_eq!(
            preserved,
            valid_path.to_str(),
            "valid Unicode must round-trip exactly"
        );
        context.write_summary(0);

        assert_eq!(
            context.entry_count, 0,
            "an invalid path is never emitted as an entry"
        );
        assert_eq!(context.issue_count, 1, "the invalid entry is reported once");
        let output = String::from_utf8(context.writer).expect("scanner output remains UTF-8 JSONL");
        assert!(output.contains(&format!(
            "\"issue\":{{\"path\":{},\"code\":\"non_utf8_path\"",
            json_string(root_path)
        )));
        assert!(
            !output.contains('�'),
            "a lossy replacement path must never be emitted"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn firmlinks_are_only_suppressed_during_full_volume_scans() {
        let data = Path::new("/System/Volumes/Data");
        assert!(volume_mirrors(data).is_empty());
        assert!(volume_mirrors(Path::new("/Users")).is_empty());
        let mirrors = volume_mirrors(Path::new("/"));
        assert!(!mirrors.contains(data));
        for mirror in &mirrors {
            assert!(mirror.starts_with(data));
        }
        if let (Ok(a), Ok(b)) = (
            fs::symlink_metadata("/Users"),
            fs::symlink_metadata(data.join("Users")),
        ) {
            if (a.dev(), a.ino()) == (b.dev(), b.ino()) && fs::read_dir("/Users").is_ok() {
                assert!(mirrors.contains(&data.join("Users")));
            }
        }
    }

    #[test]
    fn directory_changes_keep_recent_edits_and_propagate_missing_dates() {
        assert_eq!(combine_changes(40, 210), 210);
        assert_eq!(combine_changes(500, 100), 500);
        assert_eq!(combine_changes(0, 210), 0);
        assert_eq!(combine_changes(210, 0), 0);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn interactive_scans_flush_without_sleeping_and_scheduled_scans_stay_throttled() {
        assert_eq!(ScanProfile::Interactive.yield_policy(), (512, Duration::ZERO));
        assert_eq!(
            ScanProfile::Background.yield_policy(),
            (64, Duration::from_millis(2))
        );
    }

    #[test]
    fn scan_profiles_default_to_interactive_and_accept_background() {
        assert_eq!(ScanProfile::parse(None), ScanProfile::Interactive);
        assert_eq!(
            ScanProfile::parse(Some("unknown")),
            ScanProfile::Interactive
        );
        assert_eq!(
            ScanProfile::parse(Some("background")),
            ScanProfile::Background
        );
    }
}
