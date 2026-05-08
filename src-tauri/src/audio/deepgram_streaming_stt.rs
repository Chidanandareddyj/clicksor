#[allow(dead_code)]
pub struct DeepgramStreamingSttSession {
    pub temporary_token: String,
}

impl DeepgramStreamingSttSession {
    #[allow(dead_code)]
    pub fn new(temporary_token: String) -> Self {
        Self { temporary_token }
    }
}
