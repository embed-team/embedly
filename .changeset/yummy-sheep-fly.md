---
"@embedly/platforms": patch
"@embedly/logging": patch
"@embedly/api": patch
---

Return a post unavailable error for deleted, private, or region-blocked TikTok videos and retry once when the TikTok player API responds with HTTP 403.
