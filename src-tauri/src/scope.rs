use crate::error::{Error, Result};
use std::{
    collections::HashSet,
    fs,
    path::{Component, Path, PathBuf},
};

pub fn checked(path: &Path) -> Result<()> {
    let raw = path.to_str().ok_or(Error::Invalid)?;
    if raw.len() > 32768 || raw.contains('\0') || !path.is_absolute() {
        return Err(Error::Invalid);
    }
    // Path::components normalizes "." and repeated separators. Validate the raw spelling too.
    #[cfg(windows)]
    if raw.starts_with(r"\\?\") || raw.starts_with(r"\\.\") {
        return Err(Error::Invalid);
    }
    let rebuilt = path
        .components()
        .try_fold(PathBuf::new(), |mut output, part| {
            match part {
                Component::ParentDir | Component::CurDir => return Err(Error::Invalid),
                #[cfg(windows)]
                Component::Normal(name) => validate_name(name.to_str().ok_or(Error::Invalid)?)?,
                _ => {}
            }
            output.push(part);
            Ok(output)
        })?;
    if rebuilt.as_os_str() != path.as_os_str() {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub fn validate_name(name: &str) -> Result<()> {
    let stem = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.starts_with("COM") || stem.starts_with("LPT"))
            && matches!(
                &stem[3..],
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            );
    if name.is_empty()
        || name.len() > 255
        || name.ends_with(['.', ' '])
        || name.contains(|c| {
            matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c <= '\u{1f}'
        })
        || reserved
    {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0 // FILE_ATTRIBUTE_REPARSE_POINT
    }
    #[cfg(not(windows))]
    metadata.is_symlink()
}

pub fn verify_chain(path: &Path, missing_leaf: bool) -> Result<()> {
    checked(path)?;
    let mut current = PathBuf::new();
    let mut parts = path.components().peekable();
    while let Some(part) = parts.next() {
        current.push(part);
        if matches!(part, Component::Prefix(_) | Component::RootDir) {
            continue;
        }
        let leaf = parts.peek().is_none();
        match fs::symlink_metadata(&current) {
            Ok(metadata) if is_link(&metadata) => return Err(Error::Link),
            Ok(metadata) if !leaf && !metadata.is_dir() => return Err(Error::Missing),
            Ok(_) => {}
            Err(error) if leaf && missing_leaf && error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(());
            }
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

pub fn picked(path: &Path, missing_leaf: bool) -> Result<PathBuf> {
    let result = match fs::symlink_metadata(path) {
        Ok(metadata) if is_link(&metadata) => return Err(Error::Link),
        Ok(_) => dunce::canonicalize(path)?,
        Err(error) if missing_leaf && error.kind() == std::io::ErrorKind::NotFound => {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or(Error::Invalid)?;
            validate_name(name)?;
            dunce::canonicalize(path.parent().ok_or(Error::Invalid)?)?.join(name)
        }
        Err(error) => return Err(error.into()),
    };
    checked(&result)?;
    Ok(result)
}

#[derive(Default)]
pub struct Scope {
    pub root: Option<PathBuf>,
    files: HashSet<PathBuf>,
}

impl Scope {
    pub fn with_root(root: Option<PathBuf>) -> Self {
        Self {
            root,
            files: HashSet::new(),
        }
    }

    pub fn grant(&mut self, path: PathBuf) {
        self.files.insert(path);
    }

    pub fn move_grant(&mut self, from: &Path, to: &Path) {
        let moved: Vec<_> = self
            .files
            .iter()
            .filter_map(|path| {
                path.strip_prefix(from).ok().map(|suffix| {
                    let target = if suffix.as_os_str().is_empty() {
                        to.to_path_buf()
                    } else {
                        to.join(suffix)
                    };
                    (path.clone(), target)
                })
            })
            .collect();
        for (old, new) in moved {
            self.files.remove(&old);
            self.files.insert(new);
        }
    }

    pub fn verify(&self, path: &Path, workspace_only: bool, missing_leaf: bool) -> Result<()> {
        checked(path)?;
        if !(self
            .root
            .as_ref()
            .is_some_and(|root| path.starts_with(root))
            || !workspace_only && self.files.contains(path))
        {
            return Err(Error::Outside);
        }
        verify_chain(path, missing_leaf)
    }
}
