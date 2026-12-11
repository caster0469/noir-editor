mod environment;
mod error;
mod files;
mod formatter;
mod git;
mod github;
mod lsp;
mod project_detection;
mod runner;
mod scope;
mod settings;
mod terminal;
mod text;
mod watcher;

mod desktop;
pub use desktop::run;

#[cfg(test)]
mod tests;
