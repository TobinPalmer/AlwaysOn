//! Isolated agent data for tests, including tests that reopen the same config.
use ao_core::{paths::Paths, Ctx};
use std::path::PathBuf;

pub struct TestData(PathBuf);

impl TestData {
    pub fn new() -> Self {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root).unwrap();
        Self(root)
    }

    pub fn open(&self) -> Ctx {
        Ctx::new(Paths {
            data: self.0.clone(),
        })
    }
}

impl Drop for TestData {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
