fn main() -> Result<(), Box<dyn std::error::Error>> {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "noir",
            "subscribe",
            "project_process",
            "detect_environment",
            "open_local_url",
            "live_preview",
            "github_auth",
            "github_pr",
            "github_repos",
            "github_clone",
            "git",
        ]),
    ))?;
    Ok(())
}
