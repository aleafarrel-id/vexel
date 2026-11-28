import { describe, expect, it } from "bun:test";
import { createApp } from "../app";
import { parseEnv, resolveCookieSecure } from "../config/env";

describe("@vexel/api bootstrap & LAN/Cloud config", () => {
  it("returns ok health payload with configured drivers", async () => {
    const env = parseEnv({
      NODE_ENV: "test",
      DB_DRIVER: "sqlite",
      STORAGE_DRIVER: "local",
    });
    const app = createApp(env);

    const response = await app.request("/api/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "ok",
      db: "sqlite",
      storage: "local",
    });
  });

  it("disables Secure cookie on CasaOS HTTP LAN and enables it behind trusted HTTPS proxy", () => {
    expect(
      resolveCookieSecure({
        cookieSecureEnv: "auto",
        appUrl: "http://192.168.1.50:8080",
        trustProxy: false,
      }),
    ).toBe(false);

    expect(
      resolveCookieSecure({
        cookieSecureEnv: "auto",
        appUrl: "http://192.168.1.50:8080",
        trustProxy: true,
        forwardedProtoHeader: "https",
      }),
    ).toBe(true);

    expect(
      resolveCookieSecure({
        cookieSecureEnv: "auto",
        appUrl: "https://drive.example.com",
        trustProxy: false,
      }),
    ).toBe(true);
  });
});
