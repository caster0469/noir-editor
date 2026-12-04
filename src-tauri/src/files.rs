use crate::{
    error::{Error, Result},
    scope::{Scope, is_link, picked, validate_name, verify_chain},
    text::{self, MAX_BYTES, Text},
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, Metadata, OpenOptions, Permissions},
    io::{Read, Write},
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Project {
    pub path: PathBuf,
    pub name: String,
}

impl Project {
    pub fn from_path(path: PathBuf) -> Result<Self> {
        if !fs::symlink_metadata(&path)?.is_dir() {
            return Err(Error::Invalid);
        }
        Ok(Self {
            name: name(&path)?,
            path,
        })
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    File,
    Directory,
    Link,
}

#[derive(Debug, Serialize)]
pub struct Entry {
    pub path: PathBuf,
    pub name: String,
    pub kind: Kind,
}

#[derive(Debug, Serialize)]
pub struct Document {
    pub path: PathBuf,
    pub name: String,
    pub revision: String,
    #[serde(flatten)]
    content: Text,
}

fn name(path: &Path) -> Result<String> {
    path.file_name()
        .unwrap_or(path.as_os_str())
        .to_str()
        .map(str::to_owned)
        .ok_or(Error::Unsupported)
}

impl Document {
    fn new(path: &Path, bytes: &[u8]) -> Result<Self> {
        Ok(Self {
            path: path.to_owned(),
            name: name(path)?,
            revision: text::revision(bytes),
            content: text::decode(bytes)?,
        })
    }
}

pub fn temporary(name: &str) -> bool {
    name.starts_with(".noir-") && name.ends_with(".tmp")
}

fn kind(metadata: &Metadata) -> Result<Kind> {
    if is_link(metadata) {
        Ok(Kind::Link)
    } else if metadata.is_dir() {
        Ok(Kind::Directory)
    } else if metadata.is_file() {
        Ok(Kind::File)
    } else {
        Err(Error::Unsupported)
    }
}

pub fn list(scope: &Scope, path: &Path) -> Result<Vec<Entry>> {
    scope.verify(path, true, false)?;
    let mut entries = Vec::new();
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let Some(name) = entry
            .file_name()
            .into_string()
            .ok()
            .filter(|name| !temporary(name))
        else {
            continue;
        };
        let target = entry.path();
        match fs::symlink_metadata(&target) {
            Ok(metadata) => {
                if let Ok(kind) = kind(&metadata) {
                    entries.push(Entry {
                        path: target,
                        name,
                        kind,
                    });
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    scope.verify(path, true, false)?;
    entries.sort_by(|a, b| {
        (b.kind == Kind::Directory)
            .cmp(&(a.kind == Kind::Directory))
            .then_with(|| natural_cmp(&a.name.to_lowercase(), &b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(entries)
}

fn natural_cmp(mut left: &str, mut right: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering::Equal;
    while let (Some(a), Some(b)) = (left.chars().next(), right.chars().next()) {
        if a.is_ascii_digit() && b.is_ascii_digit() {
            let a_end = left.bytes().take_while(u8::is_ascii_digit).count();
            let b_end = right.bytes().take_while(u8::is_ascii_digit).count();
            let a_num = left[..a_end].trim_start_matches('0');
            let b_num = right[..b_end].trim_start_matches('0');
            let order = a_num.len().cmp(&b_num.len()).then_with(|| a_num.cmp(b_num));
            if order != Equal {
                return order;
            }
            left = &left[a_end..];
            right = &right[b_end..];
        } else {
            let order = a.cmp(&b);
            if order != Equal {
                return order;
            }
            left = &left[a.len_utf8()..];
            right = &right[b.len_utf8()..];
        }
    }
    left.len().cmp(&right.len())
}

pub fn create(scope: &Scope, parent: &Path, name: String, kind: Kind) -> Result<Entry> {
    validate_name(&name)?;
    let path = parent.join(&name);
    scope.verify(&path, true, true)?;
    match kind {
        Kind::File => {
            File::create_new(&path)?;
        }
        Kind::Directory => fs::create_dir(&path)?,
        Kind::Link => return Err(Error::Invalid),
    }
    Ok(Entry { path, name, kind })
}

pub fn mutable(scope: &Scope, path: &Path) -> Result<()> {
    scope.verify(path, true, false)?;
    if scope.root.as_deref() == Some(path) {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub fn rename(scope: &mut Scope, path: &Path, name: String) -> Result<Entry> {
    mutable(scope, path)?;
    validate_name(&name)?;
    let target = path.parent().ok_or(Error::Invalid)?.join(&name);
    let original = fs::symlink_metadata(path)?;
    let kind = kind(&original)?;
    if path != target {
        scope.verify(&target, true, true)?;
        let case_only = match fs::symlink_metadata(&target) {
            #[cfg(any(target_os = "windows", target_os = "macos"))]
            Ok(_)
                if path.to_string_lossy().to_lowercase()
                    == target.to_string_lossy().to_lowercase()
                    && dunce::canonicalize(path)? == dunce::canonicalize(&target)? =>
            {
                true
            }
            Ok(_) => return Err(Error::Exists),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(error) => return Err(error.into()),
        };
        mutable(scope, path)?;
        rename_to(path, &target, case_only)?;
        scope.move_grant(path, &target);
    }
    Ok(Entry {
        path: target,
        name,
        kind,
    })
}

fn rename_to(from: &Path, to: &Path, case_only: bool) -> Result<()> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if !case_only {
        use rustix::fs::{CWD, RenameFlags, renameat_with};
        return renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE)
            .map_err(|error| std::io::Error::from(error).into());
    }
    #[cfg(windows)]
    if !case_only {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::MoveFileW;
        let from: Vec<_> = from.as_os_str().encode_wide().chain([0]).collect();
        let to: Vec<_> = to.as_os_str().encode_wide().chain([0]).collect();
        // Both buffers remain valid for the call and are NUL-terminated.
        return if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } != 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error().into())
        };
    }
    fs::rename(from, to)?;
    Ok(())
}

pub fn workspace_bytes(scope: &Scope, path: &Path) -> Result<Vec<u8>> {
    snapshot(path, || scope.verify(path, true, false)).map(|(bytes, _)| bytes)
}

pub fn read(scope: &Scope, path: &Path) -> Result<Document> {
    let (bytes, _) = snapshot(path, || scope.verify(path, false, false))?;
    Document::new(path, &bytes)
}

pub fn open(scope: &mut Scope, path: &Path) -> Result<Document> {
    let target = picked(path, false)?;
    let (bytes, _) = snapshot(&target, || verify_chain(&target, false))?;
    let document = Document::new(&target, &bytes)?;
    scope.grant(target);
    Ok(document)
}

pub fn target_info(path: &Path) -> Result<(PathBuf, Option<String>)> {
    let target = picked(path, true)?;
    let revision = match snapshot(&target, || verify_chain(&target, false)) {
        Ok((bytes, _)) => {
            text::decode(&bytes)?;
            Some(text::revision(&bytes))
        }
        Err(Error::Missing) => None,
        Err(error) => return Err(error),
    };
    Ok((target, revision))
}

pub fn save(scope: &Scope, path: &Path, content: &Text, revision: &str) -> Result<Document> {
    if revision.len() != 64
        || !revision
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
    {
        return Err(Error::Invalid);
    }
    save_to(path, content, Some(revision), || {
        scope.verify(path, false, true)
    })
}

pub fn save_picked(
    scope: &mut Scope,
    target: &Path,
    content: &Text,
    revision: Option<&str>,
) -> Result<Document> {
    let document = save_to(target, content, revision, || verify_chain(target, true))?;
    scope.grant(target.to_owned());
    Ok(document)
}

fn save_to(
    path: &Path,
    content: &Text,
    revision: Option<&str>,
    verify: impl Fn() -> Result<()>,
) -> Result<Document> {
    let bytes = text::encode(content)?;
    let check = || match snapshot(path, &verify) {
        Ok((current, permissions)) if Some(text::revision(&current).as_str()) == revision => {
            text::decode(&current)?;
            options(true).open(path)?;
            Ok(Some(permissions))
        }
        Err(Error::Missing) if revision.is_none() => Ok(None),
        Err(Error::Missing) | Ok(_) => Err(Error::Conflict),
        Err(error) => Err(error),
    };
    let permissions = check()?;
    write_atomic(path, &bytes, permissions, revision.is_none(), || {
        check().map(drop)
    })?;
    Document::new(path, &bytes)
}

pub fn write_atomic(
    path: &Path,
    bytes: &[u8],
    permissions: Option<Permissions>,
    exclusive: bool,
    validate: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let parent = path.parent().ok_or(Error::Invalid)?;
    let mut temp = tempfile::Builder::new()
        .prefix(".noir-")
        .suffix(".tmp")
        .tempfile_in(parent)?;
    temp.write_all(bytes)?;
    if let Some(permissions) = permissions {
        temp.as_file().set_permissions(permissions)?;
    }
    temp.as_file().sync_all()?;
    validate()?;
    if exclusive {
        temp.persist_noclobber(path)
            .map_err(|error| Error::from(error.error))?;
    } else {
        temp.persist(path)
            .map_err(|error| Error::from(error.error))?;
    }
    #[cfg(unix)]
    if let Err(error) = File::open(parent).and_then(|directory| directory.sync_all()) {
        tracing::debug!(kind = ?error.kind(), "Could not synchronize the parent directory");
    }
    Ok(())
}

fn options(write: bool) -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(!write).write(write);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    options
}

#[cfg(unix)]
fn identity(file: &File) -> Result<(u64, u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata()?;
    Ok((metadata.dev(), metadata.ino(), metadata.nlink()))
}

#[cfg(windows)]
fn identity(file: &File) -> Result<(u64, u64, u64)> {
    use winapi_util::file::information;
    let info = information(file)?;
    Ok((
        info.volume_serial_number(),
        info.file_index(),
        info.number_of_links(),
    ))
}

fn snapshot(path: &Path, verify: impl Fn() -> Result<()>) -> Result<(Vec<u8>, Permissions)> {
    verify()?;
    let before = fs::symlink_metadata(path)?;
    if !before.is_file() || is_link(&before) {
        return Err(Error::Unsupported);
    }
    let mut file = options(false).open(path)?;
    let metadata = file.metadata()?;
    let opened = identity(&file)?;
    if !metadata.is_file() || is_link(&metadata) || opened.2 != 1 {
        return Err(Error::Unsupported);
    }
    if metadata.len() > MAX_BYTES as u64 {
        return Err(Error::TooLarge);
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    (&mut file)
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_BYTES {
        return Err(Error::TooLarge);
    }
    verify()?;
    let current = options(false).open(path)?;
    let after = file.metadata()?;
    if identity(&current)? != opened
        || after.len() != metadata.len()
        || after.modified()? != metadata.modified()?
        || after.len() != bytes.len() as u64
    {
        return Err(Error::Conflict);
    }
    Ok((bytes, after.permissions()))
}

const MAX_WORKSPACE_FILES: usize = 5_000;

fn ignored_workspace_dir(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | "dist"
            | "target"
            | ".next"
            | ".nuxt"
            | ".svelte-kit"
            | ".turbo"
            | ".cache"
            | "out"
            | "build"
            | "__pycache__"
            | ".venv"
            | "venv"
    )
}

pub fn list_workspace_files(scope: &Scope) -> Result<Vec<String>> {
    let Some(root) = scope.root.as_deref() else {
        return Ok(Vec::new());
    };
    scope.verify(root, true, false)?;

    let mut files = Vec::new();
    let mut queue = std::collections::VecDeque::from([root.to_path_buf()]);

    while let Some(dir) = queue.pop_front() {
        if files.len() >= MAX_WORKSPACE_FILES {
            break;
        }
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(error)
                if dir != root
                    && matches!(
                        error.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
                    ) =>
            {
                continue;
            }
            Err(error) => return Err(error.into()),
        };

        let mut children = Vec::new();
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => continue,
            };
            let Some(name) = entry
                .file_name()
                .into_string()
                .ok()
                .filter(|name| !temporary(name))
            else {
                continue;
            };
            children.push((name, entry.path()));
        }
        children.sort_by(|a, b| a.0.cmp(&b.0));

        for (name, target) in children {
            let metadata = match fs::symlink_metadata(&target) {
                Ok(metadata) => metadata,
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
                    ) =>
                {
                    continue;
                }
                Err(error) => return Err(error.into()),
            };
            if is_link(&metadata) {
                continue;
            }
            if metadata.is_dir() {
                if !ignored_workspace_dir(&name) {
                    queue.push_back(target);
                }
            } else if metadata.is_file() {
                if let Ok(rel) = target.strip_prefix(root) {
                    let parts: Vec<&str> = rel
                        .components()
                        .filter_map(|component| match component {
                            std::path::Component::Normal(part) => part.to_str(),
                            _ => None,
                        })
                        .collect();
                    if !parts.is_empty() {
                        files.push(parts.join("/"));
                        if files.len() >= MAX_WORKSPACE_FILES {
                            break;
                        }
                    }
                }
            }
        }
    }

    files.sort_by(|a, b| {
        a.to_lowercase()
            .cmp(&b.to_lowercase())
            .then_with(|| a.cmp(b))
    });
    Ok(files)
}

const MAX_SEARCH_HITS: usize = 500;
const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_PREVIEW_CHARS: usize = 200;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: PathBuf,
    pub line: usize,
    pub column: usize,
    pub preview: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub hits: Vec<SearchHit>,
    pub truncated: bool,
}

fn is_binary_byte(byte: u8) -> bool {
    matches!(byte, 0..=8 | 11..=12 | 14..=31 | 127)
}

fn decode_searchable_text(bytes: &[u8]) -> Option<&str> {
    let body = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    if body.iter().copied().any(is_binary_byte) {
        return None;
    }
    std::str::from_utf8(body).ok()
}

fn format_preview(line: &str) -> String {
    let trimmed = line.trim();
    let mut chars = trimmed.chars();
    let preview: String = chars.by_ref().take(MAX_PREVIEW_CHARS).collect();
    if chars.next().is_some() {
        format!("{preview}…")
    } else {
        preview
    }
}

pub fn search_workspace(
    scope: &Scope,
    query: &str,
    case_sensitive: bool,
) -> Result<SearchResult> {
    let Some(root) = scope.root.as_deref() else {
        return Ok(SearchResult {
            hits: Vec::new(),
            truncated: false,
        });
    };
    if query.is_empty() {
        return Ok(SearchResult {
            hits: Vec::new(),
            truncated: false,
        });
    }
    scope.verify(root, true, false)?;

    let needle_lower = if case_sensitive {
        String::new()
    } else {
        query.to_lowercase()
    };

    let mut hits = Vec::new();
    let mut truncated = false;
    let mut queue = std::collections::VecDeque::from([root.to_path_buf()]);

    'walk: while let Some(dir) = queue.pop_front() {
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(error)
                if dir != root
                    && matches!(
                        error.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
                    ) =>
            {
                continue;
            }
            Err(error) => return Err(error.into()),
        };

        let mut children = Vec::new();
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => continue,
            };
            let Some(name) = entry
                .file_name()
                .into_string()
                .ok()
                .filter(|name| !temporary(name))
            else {
                continue;
            };
            children.push((name, entry.path()));
        }
        children.sort_by(|a, b| a.0.cmp(&b.0));

        for (name, target) in children {
            let metadata = match fs::symlink_metadata(&target) {
                Ok(metadata) => metadata,
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
                    ) =>
                {
                    continue;
                }
                Err(error) => return Err(error.into()),
            };
            if is_link(&metadata) {
                continue;
            }
            if metadata.is_dir() {
                if !ignored_workspace_dir(&name) {
                    queue.push_back(target);
                }
                continue;
            }
            if !metadata.is_file() || metadata.len() > MAX_SEARCH_FILE_BYTES {
                continue;
            }

            let mut file = match options(false).open(&target) {
                Ok(file) => file,
                Err(_) => continue,
            };
            let opened_meta = match file.metadata() {
                Ok(meta) => meta,
                Err(_) => continue,
            };
            if !opened_meta.is_file()
                || is_link(&opened_meta)
                || opened_meta.len() > MAX_SEARCH_FILE_BYTES
            {
                continue;
            }

            let mut bytes = Vec::with_capacity(opened_meta.len() as usize);
            if (&mut file)
                .take(MAX_SEARCH_FILE_BYTES + 1)
                .read_to_end(&mut bytes)
                .is_err()
                || bytes.len() as u64 > MAX_SEARCH_FILE_BYTES
            {
                continue;
            }

            let Some(text) = decode_searchable_text(&bytes) else {
                continue;
            };

            for (idx, raw_line) in text.split('\n').enumerate() {
                let line_str = raw_line.strip_suffix('\r').unwrap_or(raw_line);
                let line_number = idx + 1;

                if case_sensitive {
                    let mut search_from = 0;
                    while let Some(pos) = line_str[search_from..].find(query) {
                        if hits.len() >= MAX_SEARCH_HITS {
                            truncated = true;
                            break 'walk;
                        }
                        let byte_col = search_from + pos;
                        let column = line_str[..byte_col].encode_utf16().count() + 1;
                        hits.push(SearchHit {
                            path: target.clone(),
                            line: line_number,
                            column,
                            preview: format_preview(line_str),
                        });
                        search_from = byte_col + query.len().max(1);
                    }
                } else {
                    let line_lower = line_str.to_lowercase();
                    let mut search_from = 0;
                    while let Some(pos) = line_lower[search_from..].find(&needle_lower) {
                        if hits.len() >= MAX_SEARCH_HITS {
                            truncated = true;
                            break 'walk;
                        }
                        let byte_col = search_from + pos;
                        let column = line_lower[..byte_col].encode_utf16().count() + 1;
                        hits.push(SearchHit {
                            path: target.clone(),
                            line: line_number,
                            column,
                            preview: format_preview(line_str),
                        });
                        search_from = byte_col + needle_lower.len().max(1);
                    }
                }
            }
        }
    }

    Ok(SearchResult { hits, truncated })
}


