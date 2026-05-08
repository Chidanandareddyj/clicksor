#[allow(dead_code)]
pub struct OpenRouterClient {
    pub proxy_chat_url: String,
}

impl OpenRouterClient {
    #[allow(dead_code)]
    pub fn new(proxy_chat_url: String) -> Self {
        Self { proxy_chat_url }
    }
}
