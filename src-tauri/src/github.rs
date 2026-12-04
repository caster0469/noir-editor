use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const SERVICE_NAME: &str = "noir-editor";
const TOKEN_USER: &str = "github-oauth-token";
const DEVICE_CODE_URL: &str = "https://github.com/login/device/code";
const ACCESS_TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
const USER_API_URL: &str = "https://api.github.com/user";
const USER_REPOS_API_URL: &str =
    "https://api.github.com/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator,organization_member";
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
    NotAuthenticated,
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

pub fn validate_github_url(raw: &str) -> Result<tauri::Url, GitHubError> {
    let url = tauri::Url::parse(raw).map_err(|_| GitHubError::InvalidUrl)?;
    if url.scheme() != "https" || url.host_str() != Some("github.com") {
        return Err(GitHubError::InvalidUrl);
    }
    Ok(url)
}

pub fn validate_verification_url(raw: &str) -> Result<tauri::Url, GitHubError> {
    validate_github_url(raw)
}

fn clear_pending(state: &GitHubState) {
    if let Ok(mut pending) = state.pending.lock() {
        *pending = None;
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitHubRepo {
    pub owner: String,
    pub repo: String,
}

fn is_valid_repo_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && !segment.contains('/')
        && !segment.contains('\\')
        && !segment.contains('?')
        && !segment.contains('#')
        && !segment.chars().any(|ch| ch.is_whitespace() || ch.is_control())
}

pub fn parse_github_repo(remote_url: &str) -> Option<GitHubRepo> {
    let trimmed = remote_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }

    let path: String = if let Some(rest) = trimmed.strip_prefix("git@github.com:") {
        rest.to_string()
    } else {
        let url = tauri::Url::parse(trimmed).ok()?;
        let scheme = url.scheme();
        if scheme != "https" && scheme != "http" && scheme != "ssh" {
            return None;
        }
        if url.host_str() != Some("github.com") {
            return None;
        }
        url.path().trim_start_matches('/').to_string()
    };

    let clean_path = path.trim_end_matches('/').strip_suffix(".git").unwrap_or(&path);
    let mut parts = clean_path.split('/');
    let owner = parts.next()?;
    let repo = parts.next()?;
    if parts.next().is_some() {
        return None;
    }

    if !is_valid_repo_segment(owner) || !is_valid_repo_segment(repo) {
        return None;
    }

    Some(GitHubRepo {
        owner: owner.to_string(),
        repo: repo.to_string(),
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PrRepoState {
    Ready,
    NotAuthenticated,
    NoWorkspace,
    NotARepository,
    NotGitHubRemote,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPullRequest {
    pub number: u64,
    pub title: String,
    pub head_branch: String,
    pub base_branch: String,
    pub author: String,
    pub url: String,
    pub draft: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrListResult {
    pub state: PrRepoState,
    pub owner: Option<String>,
    pub repo: Option<String>,
    pub pull_requests: Vec<GitHubPullRequest>,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub enum PrRequest {
    List,
    Create {
        title: String,
        body: String,
        base: String,
        draft: bool,
    },
    OpenUrl {
        url: String,
    },
}

#[derive(Serialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum PrResponse {
    List(PrListResult),
    Created(GitHubPullRequest),
    Ack,
}

#[derive(Deserialize)]
struct GitHubPrBranchApi {
    #[serde(rename = "ref")]
    branch_ref: String,
}

#[derive(Deserialize)]
struct GitHubPrAuthorApi {
    login: String,
}

#[derive(Deserialize)]
struct GitHubPrApi {
    number: u64,
    title: String,
    html_url: String,
    draft: Option<bool>,
    user: Option<GitHubPrAuthorApi>,
    head: GitHubPrBranchApi,
    base: GitHubPrBranchApi,
}

#[derive(Deserialize)]
struct GitHubApiErrorDetail {
    message: Option<String>,
}

#[derive(Deserialize)]
struct GitHubApiErrorBody {
    message: Option<String>,
    errors: Option<Vec<GitHubApiErrorDetail>>,
}

#[derive(Serialize)]
struct CreatePrPayload<'a> {
    title: &'a str,
    body: &'a str,
    head: &'a str,
    base: &'a str,
    draft: bool,
}

impl From<GitHubPrApi> for GitHubPullRequest {
    fn from(pr: GitHubPrApi) -> Self {
        Self {
            number: pr.number,
            title: pr.title,
            head_branch: pr.head.branch_ref,
            base_branch: pr.base.branch_ref,
            author: pr
                .user
                .map(|user| user.login)
                .unwrap_or_else(|| "unknown".to_string()),
            url: pr.html_url,
            draft: pr.draft.unwrap_or(false),
        }
    }
}

async fn extract_api_error(response: reqwest::Response) -> String {
    let status = response.status();
    if let Ok(body) = response.json::<GitHubApiErrorBody>().await {
        if let Some(detail) = body
            .errors
            .as_ref()
            .and_then(|errors| errors.iter().find_map(|item| item.message.as_ref()))
        {
            return detail.clone();
        }
        if let Some(message) = body.message {
            return message;
        }
    }
    format!("GitHub API returned HTTP {status}")
}

enum WorkspaceRepoInfo {
    Ready(GitHubRepo),
    NoWorkspace,
    NotARepository,
    NotGitHubRemote,
}

async fn resolve_workspace_repo(
    workspace_root: Option<std::path::PathBuf>,
) -> Result<WorkspaceRepoInfo, GitHubError> {
    let remote = tauri::async_runtime::spawn_blocking(move || {
        crate::git::origin_remote_url(workspace_root.as_deref())
    })
    .await
    .map_err(|_| GitHubError::Api {
        message: "Failed to inspect git repository".to_string(),
    })?;

    match remote {
        Ok(Some(url)) => match parse_github_repo(&url) {
            Some(repo) => Ok(WorkspaceRepoInfo::Ready(repo)),
            None => Ok(WorkspaceRepoInfo::NotGitHubRemote),
        },
        Ok(None) => Ok(WorkspaceRepoInfo::NotGitHubRemote),
        Err(crate::git::GitError::NoWorkspace) => Ok(WorkspaceRepoInfo::NoWorkspace),
        Err(crate::git::GitError::NotARepository | crate::git::GitError::GitNotInstalled) => {
            Ok(WorkspaceRepoInfo::NotARepository)
        }
        Err(crate::git::GitError::Io { message } | crate::git::GitError::CommandFailed { message } | crate::git::GitError::InvalidInput { message }) => {
            Err(GitHubError::Api { message })
        }
    }
}

pub async fn list_pull_requests(
    workspace_root: Option<std::path::PathBuf>,
) -> Result<PrListResult, GitHubError> {
    let repo = match resolve_workspace_repo(workspace_root).await? {
        WorkspaceRepoInfo::Ready(repo) => repo,
        WorkspaceRepoInfo::NoWorkspace => {
            return Ok(PrListResult {
                state: PrRepoState::NoWorkspace,
                owner: None,
                repo: None,
                pull_requests: Vec::new(),
            });
        }
        WorkspaceRepoInfo::NotARepository => {
            return Ok(PrListResult {
                state: PrRepoState::NotARepository,
                owner: None,
                repo: None,
                pull_requests: Vec::new(),
            });
        }
        WorkspaceRepoInfo::NotGitHubRemote => {
            return Ok(PrListResult {
                state: PrRepoState::NotGitHubRemote,
                owner: None,
                repo: None,
                pull_requests: Vec::new(),
            });
        }
    };

    let Some(token) = load_token()? else {
        return Ok(PrListResult {
            state: PrRepoState::NotAuthenticated,
            owner: Some(repo.owner),
            repo: Some(repo.repo),
            pull_requests: Vec::new(),
        });
    };

    let client = http_client()?;
    let url = format!(
        "https://api.github.com/repos/{}/{}/pulls?state=open&per_page=30",
        repo.owner, repo.repo
    );
    let response = client
        .get(&url)
        .bearer_auth(&token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|error| GitHubError::Network {
            message: error.to_string(),
        })?;

    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Ok(PrListResult {
            state: PrRepoState::NotAuthenticated,
            owner: Some(repo.owner),
            repo: Some(repo.repo),
            pull_requests: Vec::new(),
        });
    }

    if !response.status().is_success() {
        let message = extract_api_error(response).await;
        return Err(GitHubError::Api { message });
    }

    let items = response
        .json::<Vec<GitHubPrApi>>()
        .await
        .map_err(|error| GitHubError::Api {
            message: error.to_string(),
        })?;

    Ok(PrListResult {
        state: PrRepoState::Ready,
        owner: Some(repo.owner),
        repo: Some(repo.repo),
        pull_requests: items.into_iter().map(GitHubPullRequest::from).collect(),
    })
}

pub async fn create_pull_request(
    workspace_root: Option<std::path::PathBuf>,
    title: String,
    body: String,
    base: String,
    draft: bool,
) -> Result<GitHubPullRequest, GitHubError> {
    let trimmed_title = title.trim();
    let trimmed_base = base.trim();
    if trimmed_title.is_empty() {
        return Err(GitHubError::Api {
            message: "Pull request title is required".to_string(),
        });
    }
    if trimmed_base.is_empty() {
        return Err(GitHubError::Api {
            message: "Base branch is required".to_string(),
        });
    }

    let (repo_info, head_branch) = {
        let root_for_repo = workspace_root.clone();
        let repo_info = resolve_workspace_repo(root_for_repo).await?;
        let head = tauri::async_runtime::spawn_blocking(move || {
            crate::git::current_branch_name(workspace_root.as_deref())
        })
        .await
        .map_err(|_| GitHubError::Api {
            message: "Failed to resolve current branch".to_string(),
        })?
        .map_err(|error| match error {
            crate::git::GitError::Io { message }
            | crate::git::GitError::CommandFailed { message }
            | crate::git::GitError::InvalidInput { message } => GitHubError::Api { message },
            crate::git::GitError::NoWorkspace => GitHubError::Api {
                message: "No workspace is open".to_string(),
            },
            crate::git::GitError::NotARepository | crate::git::GitError::GitNotInstalled => {
                GitHubError::Api {
                    message: "Not a git repository".to_string(),
                }
            }
        })?;
        (repo_info, head)
    };

    let repo = match repo_info {
        WorkspaceRepoInfo::Ready(repo) => repo,
        WorkspaceRepoInfo::NoWorkspace => {
            return Err(GitHubError::Api {
                message: "No workspace is open".to_string(),
            });
        }
        WorkspaceRepoInfo::NotARepository => {
            return Err(GitHubError::Api {
                message: "Not a git repository".to_string(),
            });
        }
        WorkspaceRepoInfo::NotGitHubRemote => {
            return Err(GitHubError::Api {
                message: "Origin remote is not a GitHub repository".to_string(),
            });
        }
    };

    let Some(head) = head_branch else {
        return Err(GitHubError::Api {
            message: "Cannot create a pull request from a detached HEAD".to_string(),
        });
    };

    let Some(token) = load_token()? else {
        return Err(GitHubError::Api {
            message: "Not signed in to GitHub".to_string(),
        });
    };

    let client = http_client()?;
    let url = format!(
        "https://api.github.com/repos/{}/{}/pulls",
        repo.owner, repo.repo
    );
    let payload = CreatePrPayload {
        title: trimmed_title,
        body: &body,
        head: &head,
        base: trimmed_base,
        draft,
    };

    let response = client
        .post(&url)
        .bearer_auth(&token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .json(&payload)
        .send()
        .await
        .map_err(|error| GitHubError::Network {
            message: error.to_string(),
        })?;

    if !response.status().is_success() {
        let message = extract_api_error(response).await;
        return Err(GitHubError::Api { message });
    }

    let created = response
        .json::<GitHubPrApi>()
        .await
        .map_err(|error| GitHubError::Api {
            message: error.to_string(),
        })?;

    Ok(GitHubPullRequest::from(created))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepository {
    pub full_name: String,
    pub name: String,
    pub private: bool,
    pub clone_url: String,
    pub description: Option<String>,
    pub updated_at: String,
}

#[derive(Deserialize)]
struct GitHubRepoApi {
    full_name: String,
    name: String,
    private: bool,
    clone_url: String,
    description: Option<String>,
    updated_at: String,
}

impl From<GitHubRepoApi> for GitHubRepository {
    fn from(repo: GitHubRepoApi) -> Self {
        Self {
            full_name: repo.full_name,
            name: repo.name,
            private: repo.private,
            clone_url: repo.clone_url,
            description: repo.description,
            updated_at: repo.updated_at,
        }
    }
}

pub async fn list_repositories() -> Result<Vec<GitHubRepository>, GitHubError> {
    let Some(token) = load_token()? else {
        return Err(GitHubError::NotAuthenticated);
    };

    let client = http_client()?;
    let response = client
        .get(USER_REPOS_API_URL)
        .bearer_auth(&token)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|error| GitHubError::Network {
            message: error.to_string(),
        })?;

    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        let _ = delete_token();
        return Err(GitHubError::NotAuthenticated);
    }

    if !response.status().is_success() {
        let message = extract_api_error(response).await;
        return Err(GitHubError::Api { message });
    }

    let items = response
        .json::<Vec<GitHubRepoApi>>()
        .await
        .map_err(|error| GitHubError::Api {
            message: error.to_string(),
        })?;

    Ok(items.into_iter().map(GitHubRepository::from).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_https_and_ssh_github_remotes() {
        assert_eq!(
            parse_github_repo("https://github.com/caster0469/noir-editor.git"),
            Some(GitHubRepo {
                owner: "caster0469".to_string(),
                repo: "noir-editor".to_string(),
            })
        );
        assert_eq!(
            parse_github_repo("https://github.com/caster0469/noir-editor"),
            Some(GitHubRepo {
                owner: "caster0469".to_string(),
                repo: "noir-editor".to_string(),
            })
        );
        assert_eq!(
            parse_github_repo("git@github.com:caster0469/noir-editor.git"),
            Some(GitHubRepo {
                owner: "caster0469".to_string(),
                repo: "noir-editor".to_string(),
            })
        );
        assert_eq!(
            parse_github_repo("ssh://git@github.com/caster0469/noir-editor.git"),
            Some(GitHubRepo {
                owner: "caster0469".to_string(),
                repo: "noir-editor".to_string(),
            })
        );
        assert_eq!(
            parse_github_repo("https://gitlab.com/caster0469/noir-editor.git"),
            None
        );
        assert_eq!(
            parse_github_repo("git@gitlab.com:caster0469/noir-editor.git"),
            None
        );
    }

    #[test]
    fn validates_github_urls_only() {
        assert!(validate_github_url("https://github.com/caster0469/noir-editor/pull/1").is_ok());
        assert!(validate_github_url("http://github.com/caster0469/noir-editor/pull/1").is_err());
        assert!(validate_github_url("https://evil.example/caster0469/noir-editor").is_err());
    }
}
