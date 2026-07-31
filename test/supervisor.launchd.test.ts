import { describe, expect, test } from "bun:test";
import os from "node:os";
import { renderLaunchAgentPlist } from "../src/daemon/supervisor.js";

describe("renderLaunchAgentPlist", () => {
  test("inclui label, argv da propria CLI e PATH herdado", () => {
    const previousPath = process.env.PATH;
    process.env.PATH = "/usr/bin:/opt/homebrew/bin";
    try {
      const plist = renderLaunchAgentPlist();
      expect(plist).toContain("<key>Label</key>\n    <string>com.sinapse.daemon</string>");
      expect(plist).toContain("<string>daemon</string>");
      expect(plist).toContain("<string>run</string>");
      expect(plist).toContain("<string>/usr/bin:/opt/homebrew/bin</string>");
      expect(plist).toContain(os.homedir());
    } finally {
      process.env.PATH = previousPath;
    }
  });

  test("reinicia em falha mas nao em saida limpa (KeepAlive.SuccessfulExit=false)", () => {
    const plist = renderLaunchAgentPlist();
    expect(plist).toContain("<key>KeepAlive</key>");
    expect(plist).toContain("<key>SuccessfulExit</key>\n        <false/>");
  });

  test("escapa caracteres especiais de XML no PATH", () => {
    const previousPath = process.env.PATH;
    process.env.PATH = "/a&b</path>";
    try {
      const plist = renderLaunchAgentPlist();
      expect(plist).toContain("/a&amp;b&lt;/path&gt;");
      expect(plist).not.toContain("/a&b</path>");
    } finally {
      process.env.PATH = previousPath;
    }
  });
});
