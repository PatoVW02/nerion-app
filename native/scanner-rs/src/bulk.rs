//! Darwin's getattrlistbulk(2) can return file details while listing names.
//! One page per open directory bounds memory even for very wide folders.
use super::{flags_locked, Child, SingleFile};
use std::ffi::OsStr;
use std::fs::{File, OpenOptions};
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::{ffi::OsStrExt, fs::OpenOptionsExt};
use std::path::Path;

const ATTR_CMN_ERROR: u32 = 0x2000_0000; // sys/attr.h, absent in libc
const VREG: u32 = 1; // sys/vnode.h
const COMMON: u32 = libc::ATTR_CMN_RETURNED_ATTRS
    | ATTR_CMN_ERROR
    | libc::ATTR_CMN_NAME
    | libc::ATTR_CMN_OBJTYPE
    | libc::ATTR_CMN_MODTIME
    | libc::ATTR_CMN_FLAGS;
const FILE: u32 = libc::ATTR_FILE_LINKCOUNT | libc::ATTR_FILE_ALLOCSIZE;

const PAGE_BYTES: usize = 16 * 1024;
#[repr(align(8))]
struct Page([u8; PAGE_BYTES]);

pub(super) struct Entries<'a> {
    directory: File,
    parent: &'a Path,
    page: Box<Page>,
    offset: usize,
    remaining: usize,
}

impl<'a> Entries<'a> {
    pub(super) fn open(parent: &'a Path) -> io::Result<Option<Self>> {
        let directory = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(parent)?;
        let mut entries = Self {
            directory,
            parent,
            page: Box::new(Page([0; PAGE_BYTES])),
            offset: 0,
            remaining: 0,
        };
        // Some volumes support only readdir. Reopen normally only before
        // emitting anything. A later read error must never duplicate rows.
        if entries.refill().is_err() {
            return Ok(None);
        }
        Ok(Some(entries))
    }

    fn refill(&mut self) -> io::Result<()> {
        let mut attrs = libc::attrlist {
            bitmapcount: libc::ATTR_BIT_MAP_COUNT,
            reserved: 0,
            commonattr: COMMON,
            volattr: 0,
            dirattr: 0,
            fileattr: FILE,
            forkattr: 0,
        };
        // SAFETY: both pointers live for the call. The descriptor owns an
        // open directory and the entire aligned output buffer is writable.
        let count = unsafe {
            libc::getattrlistbulk(
                self.directory.as_raw_fd(),
                std::ptr::addr_of_mut!(attrs).cast(),
                self.page.0.as_mut_ptr().cast(),
                self.page.0.len(),
                libc::FSOPT_PACK_INVAL_ATTRS.into(),
            )
        };
        if count < 0 {
            return Err(io::Error::last_os_error());
        }
        self.remaining = count as usize;
        self.offset = 0;
        Ok(())
    }
}

impl Iterator for Entries<'_> {
    type Item = io::Result<Child>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.remaining == 0 {
            if self.offset == 0 {
                return None;
            }
            if let Err(error) = self.refill() {
                self.offset = 0;
                return Some(Err(error));
            }
            if self.remaining == 0 {
                return None;
            }
        }
        let rest = &self.page.0[self.offset..];
        let Some(record) = next_record(rest) else {
            self.remaining = 0;
            self.offset = 0;
            return Some(Err(io::ErrorKind::InvalidData.into()));
        };
        self.offset += record.len();
        self.remaining -= 1;
        Some(
            decode(record)
                .map(|(name, file)| (self.parent.join(name), file))
                .ok_or_else(|| io::ErrorKind::InvalidData.into()),
        )
    }
}

fn next_record(bytes: &[u8]) -> Option<&[u8]> {
    let len = u32::from_ne_bytes(*bytes.first_chunk()?) as usize;
    if len < 36 || !len.is_multiple_of(8) {
        return None;
    }
    bytes.get(..len)
}

fn word(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_ne_bytes(*bytes.get(offset..)?.first_chunk()?))
}

fn long(bytes: &[u8], offset: usize) -> Option<i64> {
    Some(i64::from_ne_bytes(*bytes.get(offset..)?.first_chunk()?))
}

// Darwin packs fields at 4-byte boundaries. PACK_INVAL_ATTRS keeps the
// offsets fixed but a value is usable only if its returned bit is set.
// Length (4), attribute_set_t (20), error (4), then the name reference.
fn decode(record: &[u8]) -> Option<(&OsStr, Option<SingleFile>)> {
    const NAME: usize = 28;
    let common = word(record, 4)?;
    if common & libc::ATTR_CMN_NAME == 0 {
        return None;
    }
    let start = NAME.checked_add(word(record, NAME)? as usize)?;
    let length = word(record, NAME + 4)? as usize;
    if start < 60 {
        return None;
    }
    let name = record
        .get(start..start.checked_add(length)?)?
        .strip_suffix(&[0])?;
    // Never let a malformed offset or name redirect a selection outside the directory.
    if name.is_empty() || name == b"." || name == b".." || name.contains(&b'/') || name.contains(&0)
    {
        return None;
    }
    Some((
        OsStr::from_bytes(name),
        single_file(&record[..start], common),
    ))
}

fn single_file(fixed: &[u8], common: u32) -> Option<SingleFile> {
    // Always stat directories directly. Bulk data may describe an underlying
    // mount point or firmlink instead of the folder visible to the user.
    if common & COMMON != COMMON
        || word(fixed, 24)? != 0
        || word(fixed, 36)? != VREG
        || word(fixed, 16)? & FILE != FILE
        || word(fixed, 60)? != 1
    {
        return None;
    }
    // Following the object type are timespec (16), flags (4), link count (4)
    // and the physical bytes across all forks (8), in that order.
    let allocated = u64::try_from(long(fixed, 64)?).ok()?;
    if !allocated.is_multiple_of(512) {
        return None;
    }
    Some(SingleFile {
        allocated,
        modified: long(fixed, 40)?.max(0) as u64,
        locked: flags_locked(word(fixed, 56)?),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set_word(record: &mut [u8], index: usize, value: u32) {
        record[index..index + 4].copy_from_slice(&value.to_ne_bytes());
    }

    fn file_record(name: &[u8]) -> Vec<u8> {
        let len = (72 + name.len() + 1).next_multiple_of(8);
        let mut record = vec![0; len];
        for (index, value) in [
            (0, len as u32),
            (4, COMMON),
            (16, FILE),
            (28, 44),
            (32, name.len() as u32 + 1),
            (36, VREG),
            (56, libc::UF_IMMUTABLE),
            (60, 1),
        ] {
            set_word(&mut record, index, value);
        }
        record[40..48].copy_from_slice(&1700000000_i64.to_ne_bytes());
        record[64..72].copy_from_slice(&8192_i64.to_ne_bytes());
        record[72..72 + name.len()].copy_from_slice(name);
        record
    }

    #[test]
    fn accepts_a_single_regular_file_only_with_all_requested_details() {
        let record = file_record(b"a\\b");
        assert_eq!(
            decode(&record),
            Some((
                OsStr::new("a\\b"),
                Some(SingleFile {
                    locked: true,
                    allocated: 8192,
                    modified: 1700000000,
                })
            ))
        );
        for (offset, value) in [
            (4, COMMON & !libc::ATTR_CMN_FLAGS),
            (4, COMMON & !libc::ATTR_CMN_MODTIME),
            (16, FILE & !libc::ATTR_FILE_ALLOCSIZE),
            (24, libc::EPERM as u32),
            (36, 2), // directory, possibly a mount
            (36, 5), // symlink
            (60, 2), // hard link
            (64, 1), // non-block size
        ] {
            let mut incomplete = record.clone();
            set_word(&mut incomplete, offset, value);
            assert_eq!(decode(&incomplete), Some((OsStr::new("a\\b"), None)));
        }
    }

    #[test]
    fn never_reads_outside_the_record_or_builds_an_indirect_path() {
        let record = file_record(b"abc");
        for end in 0..record.len() {
            assert!(next_record(&record[..end]).is_none());
        }
        for (offset, value) in [(4, 0), (28, u32::MAX), (28, 0), (32, 3), (32, u32::MAX)] {
            let mut bad = record.clone();
            set_word(&mut bad, offset, value);
            assert!(decode(&bad).is_none());
        }
        for name in [b"".as_slice(), b".", b"..", b"/x", b"a/b", b"a\0b"] {
            assert!(decode(&file_record(name)).is_none());
        }
    }
}
