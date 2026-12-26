use crate::error::{Error, Result};
use serde::Serialize;
use std::process::Command;
#[cfg(any(unix, windows))]
use std::{io, process::Stdio};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortProcessInfo {
    pub pid: u32,
    pub name: String,
}

pub fn check_port_in_use(port: u16) -> Result<Option<PortProcessInfo>> {
    if port == 0 {
        return Err(Error::Invalid);
    }
    platform::check_port_in_use(port)
}

pub fn kill_port_process(pid: u32) -> Result<()> {
    if pid == 0 || pid == std::process::id() {
        return Err(Error::Invalid);
    }
    platform::kill_port_process(pid)
}

#[cfg(unix)]
fn parse_lsof_output(stdout: &str) -> Option<PortProcessInfo> {
    for line in stdout.lines().skip(1) {
        let mut parts = line.split_whitespace();
        let Some(raw_name) = parts.next() else {
            continue;
        };
        let Some(pid) = parts.next().and_then(|value| value.parse::<u32>().ok()) else {
            continue;
        };
        if pid == 0 {
            continue;
        }
        return Some(PortProcessInfo {
            pid,
            name: raw_name.replace("\\x20", " "),
        });
    }
    None
}

#[cfg(windows)]
fn parse_netstat_pid(stdout: &str, port: u16) -> Option<u32> {
    let port_str = port.to_string();
    for line in stdout.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 5
            || !parts[0].eq_ignore_ascii_case("tcp")
            || !parts[3].eq_ignore_ascii_case("listening")
        {
            continue;
        }
        let Some((_, local_port)) = parts[1].rsplit_once(':') else {
            continue;
        };
        if local_port != port_str {
            continue;
        }
        if let Ok(pid) = parts[4].parse::<u32>()
            && pid > 0
        {
            return Some(pid);
        }
    }
    None
}

#[cfg(windows)]
fn parse_tasklist_csv_name(stdout: &str) -> String {
    let Some(line) = stdout.lines().map(str::trim).find(|line| !line.is_empty()) else {
        return String::new();
    };
    if !line.starts_with('"') {
        return String::new();
    }
    line.split(',')
        .next()
        .map(|field| field.trim_matches('"').to_string())
        .unwrap_or_default()
}

#[cfg(unix)]
mod platform {
    use super::*;

    pub fn check_port_in_use(port: u16) -> Result<Option<PortProcessInfo>> {
        let output = match Command::new("lsof")
            .args(["-nP", &format!("-iTCP:{port}"), "-sTCP:LISTEN"])
            .stdin(Stdio::null())
            .output()
        {
            Ok(output) => output,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Error::Io),
        };
        let stdout = String::from_utf8_lossy(&output.stdout);
        let parsed = parse_lsof_output(&stdout);
        if parsed.is_some() || !output.status.success() {
            return Ok(parsed);
        }
        Ok(None)
    }

    pub fn kill_port_process(pid: u32) -> Result<()> {
        let status = Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|_| Error::Io)?;
        if status.success() {
            Ok(())
        } else {
            Err(Error::Io)
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::os::windows::process::CommandExt;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn lookup_process_name(pid: u32) -> String {
        let Ok(output) = Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
        else {
            return String::new();
        };
        if !output.status.success() {
            return String::new();
        }
        parse_tasklist_csv_name(&String::from_utf8_lossy(&output.stdout))
    }

    pub fn check_port_in_use(port: u16) -> Result<Option<PortProcessInfo>> {
        let output = match Command::new("netstat")
            .args(["-ano", "-p", "tcp"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .output()
        {
            Ok(output) => output,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Error::Io),
        };
        if !output.status.success() {
            return Err(Error::Io);
        }
        let Some(pid) = parse_netstat_pid(&String::from_utf8_lossy(&output.stdout), port) else {
            return Ok(None);
        };
        Ok(Some(PortProcessInfo {
            pid,
            name: lookup_process_name(pid),
        }))
    }

    pub fn kill_port_process(pid: u32) -> Result<()> {
        let status = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|_| Error::Io)?;
        if status.success() {
            Ok(())
        } else {
            Err(Error::Io)
        }
    }
}

#[cfg(not(any(unix, windows)))]
mod platform {
    use super::*;

    pub fn check_port_in_use(_port: u16) -> Result<Option<PortProcessInfo>> {
        Ok(None)
    }

    pub fn kill_port_process(_pid: u32) -> Result<()> {
        Err(Error::Unsupported)
    }
}
