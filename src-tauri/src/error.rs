use serde::Serialize;
use std::io;
use thiserror::Error;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Copy, Debug, Error, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Error {
    #[error("Invalid input")]
    Invalid,
    #[error("Outside the granted workspace")]
    Outside,
    #[error("Symbolic links are not supported")]
    Link,
    #[error("Item does not exist")]
    Missing,
    #[error("Item already exists")]
    Exists,
    #[error("Access denied")]
    Access,
    #[error("Unsupported file")]
    Unsupported,
    #[error("File is too large")]
    TooLarge,
    #[error("File changed on disk")]
    Conflict,
    #[error("Destination is open in the editor")]
    OpenTarget,
    #[error("Local operation failed")]
    Io,
}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        use io::ErrorKind::*;
        match error.kind() {
            NotFound | NotADirectory => Self::Missing,
            AlreadyExists => Self::Exists,
            PermissionDenied | ReadOnlyFilesystem => Self::Access,
            InvalidInput | InvalidData => Self::Invalid,
            _ => Self::Io,
        }
    }
}
