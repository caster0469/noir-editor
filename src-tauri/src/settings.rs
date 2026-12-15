use crate::{
    error::{Error, Result},
    files::{Project, write_atomic},
    scope::checked,
};
use serde::{Deserialize, Deserializer, Serialize};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const LIMIT: u64 = 256 * 1024;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Locale {
    #[default]
    En,
    Ja,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    #[default]
    Dark,
    Light,
}

macro_rules! preferences {
    ($($key:ident: $ty:ty = $default:expr),+ $(,)?) => {
        #[derive(Clone, Debug, Deserialize, Serialize)]
        #[serde(default, rename_all = "camelCase", deny_unknown_fields)]
        pub struct Preferences { $(pub $key: $ty,)+ }

        impl Default for Preferences {
            fn default() -> Self {
                Self { $($key: $default,)+ }
            }
        }

        #[derive(Debug, Default, Deserialize)]
        #[serde(default, rename_all = "camelCase", deny_unknown_fields)]
        pub struct Patch { $(#[serde(deserialize_with = "optional")] $key: Option<$ty>,)+ }

        impl Preferences {
            fn apply(&mut self, patch: Patch) {
                $(if let Some(value) = patch.$key { self.$key = value; })+
            }
        }
    };
}

fn optional<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

preferences! {
    theme: Theme = Theme::Dark,
    locale: Locale = Locale::En,
    font_family: String = "JetBrains Mono".into(),
    font_size: u8 = 14,
    line_height: f64 = 1.6,
    font_ligatures: bool = false,
    tab_size: u8 = 2,
    wrap: bool = false,
    line_numbers: bool = true,
    minimap: bool = true,
    show_dotfiles: bool = false,
    format_on_save: bool = false,
    auto_save: bool = false,
    restore_session: bool = true,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    version: u32,
    pub preferences: Preferences,
    pub recent: Vec<Project>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: 1,
            preferences: Preferences::default(),
            recent: Vec::new(),
        }
    }
}

impl Settings {
    fn validate(&mut self) -> Result<()> {
        let prefs = &mut self.preferences;
        prefs.font_family = prefs.font_family.trim().into();
        if self.version != 1
            || prefs.font_family.is_empty()
            || prefs.font_family.encode_utf16().count() > 80
            || !prefs
                .font_family
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '_' | '-'))
            || !(10..=32).contains(&prefs.font_size)
            || !(1.2..=2.4).contains(&prefs.line_height)
            || !(1..=8).contains(&prefs.tab_size)
            || self.recent.len() > 12
        {
            return Err(Error::Invalid);
        }
        for item in &self.recent {
            checked(&item.path)?;
            if item.name.is_empty() {
                return Err(Error::Invalid);
            }
        }
        Ok(())
    }
}

pub struct SettingsStore {
    path: PathBuf,
    pub current: Settings,
}

fn read(path: &Path) -> Result<Settings> {
    let mut raw = Vec::new();
    fs::File::open(path)?
        .take(LIMIT + 1)
        .read_to_end(&mut raw)?;
    if raw.len() as u64 > LIMIT {
        return Err(Error::Invalid);
    }
    let mut settings: Settings = serde_json::from_slice(&raw).map_err(|_| Error::Invalid)?;
    settings.validate()?;
    Ok(settings)
}

impl SettingsStore {
    pub fn load(path: PathBuf, fallback: Locale, legacy: &[PathBuf]) -> Result<Self> {
        let mut current = Settings::default();
        current.preferences.locale = fallback;
        let mut store = Self { path, current };
        let parent = store.path.parent().ok_or(Error::Invalid)?;
        fs::create_dir_all(parent)?;
        match read(&store.path) {
            Ok(settings) => {
                store.current = settings;
                return Ok(store);
            }
            Err(Error::Missing) => {
                if let Some(settings) = legacy.iter().find_map(|path| read(path).ok()) {
                    store.current = settings;
                }
            }
            Err(Error::Invalid) => {
                let backup = tempfile::Builder::new()
                    .prefix("settings.json.corrupt-")
                    .tempfile_in(parent)?
                    .into_temp_path();
                fs::copy(&store.path, &backup)?;
                backup.keep().map_err(|error| Error::from(error.error))?;
            }
            Err(error) => return Err(error),
        }
        store.persist(&store.current)?;
        Ok(store)
    }

    pub fn update(&mut self, patch: Patch) -> Result<Settings> {
        let mut next = self.current.clone();
        next.preferences.apply(patch);
        self.commit(next)
    }

    pub fn remember(&mut self, project: Project) -> Result<Settings> {
        let mut next = self.current.clone();
        next.recent.retain(|entry| entry.path != project.path);
        next.recent.insert(0, project);
        next.recent.truncate(12);
        self.commit(next)
    }

    fn commit(&mut self, mut next: Settings) -> Result<Settings> {
        next.validate()?;
        self.persist(&next)?;
        self.current = next;
        Ok(self.current.clone())
    }

    fn persist(&self, settings: &Settings) -> Result<()> {
        let mut data = serde_json::to_vec_pretty(settings).map_err(|_| Error::Io)?;
        data.push(b'\n');
        write_atomic(&self.path, &data, None, false, || Ok(()))
    }
}
