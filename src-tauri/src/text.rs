use crate::error::{Error, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const MAX_BYTES: usize = 8 * 1024 * 1024;
const BOM: &[u8] = b"\xef\xbb\xbf";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Encoding {
    Utf8,
    Utf8Bom,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Ending {
    Lf,
    Crlf,
    Cr,
}

impl Ending {
    fn bytes(self) -> &'static [u8] {
        match self {
            Self::Lf => b"\n",
            Self::Crlf => b"\r\n",
            Self::Cr => b"\r",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase", untagged)]
pub enum Eol {
    Uniform(Ending),
    Other(OtherEnding),
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum OtherEnding {
    Mixed,
    None,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Text {
    pub text: String,
    pub encoding: Encoding,
    pub eol: Eol,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_endings: Option<Vec<Ending>>,
}

fn binary(byte: u8) -> bool {
    matches!(byte, 0..=8 | 11..=12 | 14..=31 | 127)
}

pub fn revision(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn decode(bytes: &[u8]) -> Result<Text> {
    if bytes.len() > MAX_BYTES {
        return Err(Error::TooLarge);
    }
    let (bytes, encoding) = match bytes.strip_prefix(BOM) {
        Some(body) => (body, Encoding::Utf8Bom),
        None => (bytes, Encoding::Utf8),
    };
    std::str::from_utf8(bytes).map_err(|_| Error::Unsupported)?;
    let mut body = Vec::with_capacity(bytes.len());
    let mut endings = Vec::new();
    let mut bytes = bytes.iter().copied().peekable();
    while let Some(byte) = bytes.next() {
        let ending = match byte {
            b'\r' if bytes.next_if_eq(&b'\n').is_some() => Ending::Crlf,
            b'\r' => Ending::Cr,
            b'\n' => Ending::Lf,
            byte if binary(byte) => return Err(Error::Unsupported),
            byte => {
                body.push(byte);
                continue;
            }
        };
        body.push(b'\n');
        endings.push(ending);
    }
    let eol = match endings.first() {
        None => Eol::Other(OtherEnding::None),
        Some(first) if endings.iter().all(|ending| ending == first) => Eol::Uniform(*first),
        Some(_) => Eol::Other(OtherEnding::Mixed),
    };
    Ok(Text {
        text: String::from_utf8(body).map_err(|_| Error::Unsupported)?,
        encoding,
        eol,
        line_endings: (eol == Eol::Other(OtherEnding::Mixed)).then_some(endings),
    })
}

pub fn encode(content: &Text) -> Result<Vec<u8>> {
    if content.text.len() > MAX_BYTES {
        return Err(Error::TooLarge);
    }
    let mixed = content.eol == Eol::Other(OtherEnding::Mixed);
    if mixed != content.line_endings.is_some() {
        return Err(Error::Invalid);
    }
    let mut endings = content.line_endings.iter().flatten();
    let mut bytes = Vec::with_capacity(content.text.len());
    if content.encoding == Encoding::Utf8Bom {
        bytes.extend_from_slice(BOM);
    }
    for byte in content.text.bytes() {
        if byte == b'\r' || binary(byte) {
            return Err(Error::Invalid);
        }
        if byte == b'\n' {
            let ending = match content.eol {
                Eol::Uniform(ending) => ending,
                Eol::Other(OtherEnding::None) => Ending::Lf,
                Eol::Other(OtherEnding::Mixed) => *endings.next().ok_or(Error::Invalid)?,
            };
            bytes.extend_from_slice(ending.bytes());
        } else {
            bytes.push(byte);
        }
    }
    if endings.next().is_some() {
        return Err(Error::Invalid);
    }
    if bytes.len() > MAX_BYTES {
        return Err(Error::TooLarge);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_utf8_bom_and_mixed_endings() -> Result<()> {
        let bytes = "\u{feff}日本語\r\nABC\rDEF\n".as_bytes();
        let content = decode(bytes)?;
        assert_eq!(content.text, "日本語\nABC\nDEF\n");
        assert_eq!(content.eol, Eol::Other(OtherEnding::Mixed));
        assert_eq!(encode(&content)?, bytes);
        assert_eq!(decode(b"")?.eol, Eol::Other(OtherEnding::None));
        assert_eq!(decode(b"\xff\xfe\0"), Err(Error::Unsupported));
        assert_eq!(decode(b"\0"), Err(Error::Unsupported));
        Ok(())
    }
}
