use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const SERVICE_NAME: &str = "noir-editor";
const TOKEN_USER: &str = "github-oauth-token";
const DEVICE_CODE_URL: &str = "https://github.com/login/device/code";
const ACCESS_TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
const USER_API_URL: &str = "https://api.github.com/user";
const OAUTH_SCOPE: &str = "repo read:user";
const DEFAULT_GITHUB_CLIENT_ID: &str = "Ov23liaR5rARHXypw2G6";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubUser {
    pub login: String,
    pub avatar_url: String,
    pub name: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub authenticated: bool,
    pub user: Option<GitHubUser>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceFlowStart {
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum DevicePollResult {
    Pending,
    SlowDown { interval: u64 },
    Authorized { user: GitHubUser },
    Expired,
    Denied,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "code", rename_all = "camelCase")]
pub enum GitHubError {
    MissingClientId,
    NoPendingFlow,
    InvalidUrl,
    Keychain { message: String },
    Network { message: String },
    Api { message: String },
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Status,
    StartDeviceFlow,
    PollDeviceFlow,
    CancelDeviceFlow,
    Logout,
    OpenVerification { url: String },
}

#[derive(Serialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum Response {
    Status(AuthStatus),
    DeviceFlow(DeviceFlowStart),
    Poll(DevicePollResult),
    Ack,
}

struct PendingDeviceFlow {
    device_code: String,
    interval: u64,
    expires_at: Instant,
}

#[derive(Default)]
pub struct GitHubState {
    pending: Mutex<Option<PendingDeviceFlow>>,
}

#[derive(Deserialize)]
struct DeviceCodeApiResponse {
    device_code: Option<String>,
    user_code: Option<String>,
    verification_uri: Option<String>,
    expires_in: Option<u64>,
    interval: Option<u64>,
    error: Option<String>,
    error_description: Option<String>,
}

#[derive(Deserialize)]
struct AccessTokenApiResponse {
    access_token: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
    interval: Option<u64>,
}

#[derive(Deserialize)]
struct GitHubUserApiResponse {
    login: String,
    avatar_url: String,
    name: Option<String>,
}

pub fn client_id() -> Result<String, GitHubError> {
    if let Ok(value) = std::env::var("NOIR_GITHUB_CLIENT_ID") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }
    if let Some(value) = option_env!("NOIR_GITHUB_CLIENT_ID") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }
    Ok(DEFAULT_GITHUB_CLIENT_ID.to_string())
}

fn http_client() -> Result<reqwest::Client, GitHubError> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("Noir-Editor")
        .build()
        .map_err(|error| GitHubError::Network {
            message: error.to_string(),
        })
}

fn keyring_entry() -> Result<keyring::Entry, GitHubError> {
    keyring::Entry::new(SERVICE_NAME, TOKEN_USER).map_err(|error| GitHubError::Keychain {
        message: error.to_string(),
    })
}

fn save_token(token: &str) -> Result<(), GitHubError> {
    keyring_entry()?
        .set_password(token)
        .map_err(|error| GitHubError::Keychain {
            message: error.to_string(),
        })
}

pub(crate) fn load_token() -> Result<Option<String>, GitHubError> {
    match keyring_entry()?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(GitHubError::Keychain {
            message: error.to_string(),
        }),
    }
}

fn delete_token() -> Result<(), GitHubError> {
    match keyring_entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(GitHubError::Keychain {
            message: error.to_string(),
        }),
    }
}

enum UserFetch {
    Ok(GitHubUser),
    Unauthorized,
}

async fn fetch_user(client: &reqwest::Client, token: &str) -> Result<UserFetch, GitHubError> {
    let response = client
        .get(USER_API_URL)
        .bearer_auth(token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|error| GitHubError::Network {
            message: error.to_string(),
        })?;

    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Ok(UserFetch::Unauthorized);
    }

    if !response.status().is_success() {
        let status = response.status();
        return Err(GitHubError::Api {
            message: format!("GitHub API returned HTTP {status}"),
        });
    }

    let user = response
        .json::<GitHubUserApiResponse>()
        .await
        .map_err(|error| GitHubError::Api {
            message: error.to_string(),
        })?;

    Ok(UserFetch::Ok(GitHubUser {
        login: user.login,
        avatar_url: user.avatar_url,
        name: user.name,
    }))
}

pub async fn status() -> Result<AuthStatus, GitHubError> {
    let Some(token) = load_token()? else {
        return Ok(AuthStatus {
            authenticated: false,
            user: None,
        });
    };

    let client = http_client()?;
    match fetch_user(&client, &token).await? {
        UserFetch::Ok(user) => Ok(AuthStatus {
            authenticated: true,
            user: Some(user),
        }),
        UserFetch::Unauthorized => {
            let _ = delete_token();
            Ok(AuthStatus {
                authenticated: false,
                user: None,
            })
        }
    }
}

pub async fn start_device_flow(state: &GitHubState) -> Result<DeviceFlowStart, GitHubError> {
    let id = client_id()?;
    let client = http_client()?;

    let response = client
        .post(DEVICE_CODE_URL)
        .header("Accept", "application/json")
        .form(&[("client_id", id.as_str()), ("scope", OAUTH_SCOPE)])
        .send()
        .await
        .map_err(|error| GitHubError::Network {
            message: error.to_string(),
        })?;

    if !response.status().is_success() {
        let status = response.status();
        return Err(GitHubError::Api {
            message: format!("GitHub device code request failed with HTTP {status}"),
        });
    }

    let payload = response
        .json::<DeviceCodeApiResponse>()
        .await
        .map_err(|error| GitHubError::Api {
            message: error.to_string(),
        })?;

    if let Some(error) = payload.error {
        return Err(GitHubError::Api {
            message: payload.error_description.unwrap_or(error),
        });
    }

    let device_code = payload.device_code.ok_or_else(|| GitHubError::Api {
        message: "Missing device_code in GitHub response".to_string(),
    })?;
    let user_code = payload.user_code.ok_or_else(|| GitHubError::Api {
        message: "Missing user_code in GitHub response".to_string(),
    })?;
    let verification_uri = payload
        .verification_uri
        .unwrap_or_else(|| "https://github.com/login/device".to_string());
    let expires_in = payload.expires_in.unwrap_or(900);
    let interval = payload.interval.unwrap_or(5).max(1);

    let expires_at = Instant::now() + Duration::from_secs(expires_in);
    let mut pending = state.pending.lock().map_err(|_| GitHubError::Api {
        message: "Failed to acquire device flow state".to_string(),
    })?;
    *pending = Some(PendingDeviceFlow {
        device_code,
        interval,
        expires_at,
    });

    Ok(DeviceFlowStart {
        user_code,
        verification_uri,
        expires_in,
        interval,
    })
}

pub async fn poll_device_flow(state: &GitHubState) -> Result<DevicePollResult, GitHubError> {
    let id = client_id()?;
    let (device_code, prev_interval) = {
        let mut pending = state.pending.lock().map_err(|_| GitHubError::Api {
            message: "Failed to acquire device flow state".to_string(),
        })?;
        let Some(flow) = pending.as_ref() else {
            return Err(GitHubError::NoPendingFlow);
        };
        if Instant::now() >= flow.expires_at {
            *pending = None;
            return Ok(DevicePollResult::Expired);
        }
        (flow.device_code.clone(), flow.interval)
    };

    let client = http_client()?;
    let response = client
        .post(ACCESS_TOKEN_URL)
        .header("Accept", "application/json")
        .form(&[
            ("client_id", id.as_str()),
            ("device_code", device_code.as_str()),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ])
        .send()
        .await
        .map_err(|error| GitHubError::Network {
            message: error.to_string(),
        })?;

    if !response.status().is_success() {
        let status = response.status();
        return Err(GitHubError::Api {
            message: format!("GitHub token poll failed with HTTP {status}"),
        });
    }

    let payload = response
        .json::<AccessTokenApiResponse>()
        .await
        .map_err(|error| GitHubError::Api {
            message: error.to_string(),
        })?;

    if let Some(token) = payload.access_token {
        let user = match fetch_user(&client, &token).await? {
            UserFetch::Ok(user) => user,
            UserFetch::Unauthorized => {
                clear_pending(state);
                return Err(GitHubError::Api {
                    message: "GitHub rejected the newly issued access token".to_string(),
                });
            }
        };
        save_token(&token)?;
        clear_pending(state);
        return Ok(DevicePollResult::Authorized { user });
    }

    match payload.error.as_deref() {
        Some("authorization_pending") => Ok(DevicePollResult::Pending),
        Some("slow_down") => {
            let next_interval = payload.interval.unwrap_or(prev_interval + 5).max(5);
            if let Ok(mut pending) = state.pending.lock()
                && let Some(flow) = pending.as_mut()
            {
                flow.interval = next_interval;
            }
            Ok(DevicePollResult::SlowDown {
                interval: next_interval,
            })
        }
        Some("expired_token") => {
            clear_pending(state);
            Ok(DevicePollResult::Expired)
        }
        Some("access_denied") => {
            clear_pending(state);
            Ok(DevicePollResult::Denied)
        }
        Some(other) => {
            clear_pending(state);
            Err(GitHubError::Api {
                message: payload
                    .error_description
                    .unwrap_or_else(|| other.to_string()),
            })
        }
        None => {
            clear_pending(state);
            Err(GitHubError::Api {
                message: "Unexpected response from GitHub token endpoint".to_string(),
            })
        }
    }
}

pub fn cancel_device_flow(state: &GitHubState) {
    clear_pending(state);
}

pub fn logout(state: &GitHubState) -> Result<AuthStatus, GitHubError> {
    clear_pending(state);
    delete_token()?;
    Ok(AuthStatus {
        authenticated: false,
        user: None,
    })
}

pub fn validate_verification_url(raw: &str) -> Result<tauri::Url, GitHubError> {
    let url = tauri::Url::parse(raw).map_err(|_| GitHubError::InvalidUrl)?;
    if url.scheme() != "https" || url.host_str() != Some("github.com") {
        return Err(GitHubError::InvalidUrl);
    }
    Ok(url)
}

fn clear_pending(state: &GitHubState) {
    if let Ok(mut pending) = state.pending.lock() {
        *pending = None;
    }
}
