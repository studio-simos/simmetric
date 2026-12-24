// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-01/CFG-02, D-01/D-02/D-08) — deployment detection matrix.
 *
 * Pure, probe-injected: no real filesystem or environment is consulted.
 * Covers precedence (desktop > coolify > docker > host-native), every docker
 * marker (dot-files, cgroup patterns, pid-1 fallback, unreadable cgroups),
 * throwing probes, every editor reason, the basename-only fileName and the
 * supervision matrix.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createNodeFsProbe,
  detectDeployment,
  type DetectInput,
  type FsProbe,
} from "../services/deploymentDetectionService";

interface LstatResult {
  isFile: boolean;
  isSymbolicLink: boolean;
}

interface ProbeOptions {
  exists?: Record<string, boolean>;
  cgroupSelf?: string | null;
  cgroupPid1?: string | null;
  root?: string | null;
  lstat?: LstatResult | null;
  access?: boolean;
}

function makeProbe(options: ProbeOptions = {}): FsProbe & {
  exists: jest.Mock;
  readText: jest.Mock;
  lstat: jest.Mock;
  access: jest.Mock;
  findRoot: jest.Mock;
} {
  const markers = options.exists ?? {};
  const cgroupSelf = options.cgroupSelf === undefined ? null : options.cgroupSelf;
  const cgroupPid1 = options.cgroupPid1 === undefined ? null : options.cgroupPid1;
  const root = options.root === undefined ? "/repo" : options.root;
  const lstat =
    options.lstat === undefined ? { isFile: true, isSymbolicLink: false } : options.lstat;
  const access = options.access === undefined ? true : options.access;

  return {
    exists: jest.fn((target: string) => markers[target] === true),
    readText: jest.fn((target: string) => {
      if (target === "/proc/self/cgroup") return cgroupSelf;
      if (target === "/proc/1/cgroup") return cgroupPid1;
      return null;
    }),
    lstat: jest.fn(() => lstat),
    access: jest.fn(() => access),
    findRoot: jest.fn(() => root),
  };
}

function detect(env: Record<string, string | undefined>, probe: FsProbe, fromDir = "/repo/packages/server") {
  const input: DetectInput = { env, fromDir, fs: probe };
  return detectDeployment(input);
}

describe("detectDeployment — deterministic precedence", () => {
  it("desktop wins over coolify, docker and host-native markers", () => {
    const probe = makeProbe({
      exists: { "/.dockerenv": true },
      cgroupSelf: "0::/docker/abc",
    });
    const state = detect(
      { SIM_DESKTOP: "1", COOLIFY_URL: "https://coolify.example", INVOCATION_ID: "x" },
      probe,
    );
    expect(state.mode).toBe("desktop");
    expect(state.editor).toEqual({ writable: false, reason: "desktop_packaged" });
    expect(state.supervision).toEqual({ supervised: false, restart: "disabled" });
    expect(probe.findRoot).not.toHaveBeenCalled();
  });

  it("coolify wins over docker and host-native markers", () => {
    const probe = makeProbe({ exists: { "/.dockerenv": true } });
    const state = detect({ COOLIFY_FQDN: "chat.example" }, probe);
    expect(state.mode).toBe("coolify");
    expect(state.editor).toEqual({ writable: false, reason: "coolify_deployment" });
    expect(state.supervision).toEqual({ supervised: true, restart: "available" });
    expect(probe.findRoot).not.toHaveBeenCalled();
  });

  it("any COOLIFY_* key counts as presence regardless of its value", () => {
    const state = detect({ COOLIFY_RESOURCE_UUID: undefined }, makeProbe());
    expect(state.mode).toBe("coolify");
  });

  it("docker wins over host-native when a container marker is present", () => {
    const probe = makeProbe({ exists: { "/.dockerenv": true } });
    const state = detect({}, probe);
    expect(state.mode).toBe("docker");
    expect(state.editor).toEqual({ writable: false, reason: "container_deployment" });
    expect(state.supervision).toEqual({ supervised: null, restart: "available" });
    // Docker never consults the host-native marker walk or env file probes.
    expect(probe.findRoot).not.toHaveBeenCalled();
    expect(probe.lstat).not.toHaveBeenCalled();
  });

  it("falls back to host-native when no platform marker exists", () => {
    const state = detect({}, makeProbe());
    expect(state.mode).toBe("host-native");
    expect(state.editor).toEqual({ writable: true, fileName: ".env" });
    expect(state.supervision).toEqual({ supervised: false, restart: "available" });
  });
});

describe("detectDeployment — docker markers", () => {
  it.each(["/.dockerenv", "/.containerenv"])("detects docker via %s", (marker) => {
    const state = detect({}, makeProbe({ exists: { [marker]: true } }));
    expect(state.mode).toBe("docker");
  });

  it.each(["docker", "containerd", "kubepods", "podman"])(
    "detects docker via /proc/self/cgroup containing %s",
    (token) => {
      const state = detect({}, makeProbe({ cgroupSelf: `0::/system.slice/${token}-scope` }));
      expect(state.mode).toBe("docker");
    },
  );

  it("falls back to /proc/1/cgroup when /proc/self/cgroup is unreadable", () => {
    const probe = makeProbe({ cgroupSelf: null, cgroupPid1: "0::/kubepods/burstable" });
    const state = detect({}, probe);
    expect(state.mode).toBe("docker");
    expect(probe.readText).toHaveBeenCalledWith("/proc/self/cgroup");
    expect(probe.readText).toHaveBeenCalledWith("/proc/1/cgroup");
  });

  it("stays host-native when neither cgroup file is readable and no marker exists", () => {
    const probe = makeProbe({ cgroupSelf: null, cgroupPid1: null });
    const state = detect({}, probe);
    expect(state.mode).toBe("host-native");
  });

  it("stays host-native when cgroup content has no recognised runtime token", () => {
    const state = detect({}, makeProbe({ cgroupSelf: "0::/" }));
    expect(state.mode).toBe("host-native");
  });
});

describe("detectDeployment — probes never throw", () => {
  it("treats an exists probe that throws as absent", () => {
    const probe = makeProbe();
    probe.exists.mockImplementation(() => {
      throw new Error("exists boom");
    });
    const state = detect({}, probe);
    expect(state.mode).toBe("host-native");
  });

  it("treats a readText probe that throws as unreadable", () => {
    const probe = makeProbe();
    probe.readText.mockImplementation(() => {
      throw new Error("read boom");
    });
    const state = detect({}, probe);
    expect(state.mode).toBe("host-native");
  });

  it("treats a throwing findRoot as no marker", () => {
    const probe = makeProbe();
    probe.findRoot.mockImplementation(() => {
      throw new Error("find boom");
    });
    const state = detect({}, probe);
    expect(state.mode).toBe("host-native");
    expect(state.editor).toEqual({ writable: false, reason: "no_root_marker" });
  });

  it("treats a throwing lstat as a missing env file", () => {
    const probe = makeProbe();
    probe.lstat.mockImplementation(() => {
      throw new Error("lstat boom");
    });
    const state = detect({}, probe);
    expect(state.editor).toEqual({ writable: false, reason: "no_env_file" });
  });

  it("treats a throwing access probe as not writable", () => {
    const probe = makeProbe();
    probe.access.mockImplementation(() => {
      throw new Error("access boom");
    });
    const state = detect({}, probe);
    expect(state.editor).toEqual({ writable: false, reason: "not_writable" });
  });

  it("never throws when every probe throws", () => {
    const probe = makeProbe();
    probe.exists.mockImplementation(() => {
      throw new Error("exists boom");
    });
    probe.readText.mockImplementation(() => {
      throw new Error("read boom");
    });
    probe.lstat.mockImplementation(() => {
      throw new Error("lstat boom");
    });
    probe.access.mockImplementation(() => {
      throw new Error("access boom");
    });
    probe.findRoot.mockImplementation(() => {
      throw new Error("root boom");
    });
    expect(() => detect({}, probe)).not.toThrow();
  });
});

describe("detectDeployment — host-native editor availability (D-02)", () => {
  it("no_root_marker when the marker walk finds nothing", () => {
    const probe = makeProbe({ root: null });
    const state = detect({}, probe);
    expect(state.editor).toEqual({ writable: false, reason: "no_root_marker" });
    expect(probe.lstat).not.toHaveBeenCalled();
  });

  it("no_env_file when .env does not exist", () => {
    const probe = makeProbe({ lstat: null });
    const state = detect({}, probe);
    expect(state.editor).toEqual({ writable: false, reason: "no_env_file" });
    expect(probe.lstat).toHaveBeenCalledWith(path.join("/repo", ".env"));
  });

  it("env_symlink when .env is a symbolic link", () => {
    const probe = makeProbe({ lstat: { isFile: false, isSymbolicLink: true } });
    const state = detect({}, probe);
    expect(state.editor).toEqual({ writable: false, reason: "env_symlink" });
    expect(probe.access).not.toHaveBeenCalled();
  });

  it("not_writable when .env is not a regular file", () => {
    const probe = makeProbe({ lstat: { isFile: false, isSymbolicLink: false } });
    const state = detect({}, probe);
    expect(state.editor).toEqual({ writable: false, reason: "not_writable" });
    expect(probe.access).not.toHaveBeenCalled();
  });

  it("not_writable when .env is not readable and writable", () => {
    const probe = makeProbe({ access: false });
    const state = detect({}, probe);
    expect(state.editor).toEqual({ writable: false, reason: "not_writable" });
    expect(probe.access).toHaveBeenCalledWith(path.join("/repo", ".env"));
  });

  it("writable only when the root marker, regular file and access probes all pass", () => {
    const probe = makeProbe();
    const state = detect({}, probe);
    expect(state.editor).toEqual({ writable: true, fileName: ".env" });
    expect(probe.findRoot).toHaveBeenCalledWith("/repo/packages/server");
  });

  it("fileName is always the basename .env, never an absolute path", () => {
    const state = detect({}, makeProbe({ root: "/very/deep/repo-root" }));
    expect(state.editor.fileName).toBe(".env");
    expect(path.isAbsolute(state.editor.fileName ?? "")).toBe(false);
    expect(JSON.stringify(state)).not.toContain("/very/deep/repo-root");
  });
});

describe("detectDeployment — supervision matrix (D-08)", () => {
  it("host-native supervised by systemd (INVOCATION_ID)", () => {
    const state = detect({ INVOCATION_ID: "abc" }, makeProbe());
    expect(state.supervision).toEqual({ supervised: true, restart: "available" });
  });

  it("host-native supervised by supervisord (SUPERVISOR_ENABLED)", () => {
    const state = detect({ SUPERVISOR_ENABLED: "1" }, makeProbe());
    expect(state.supervision).toEqual({ supervised: true, restart: "available" });
  });

  it("host-native unsupervised", () => {
    const state = detect({}, makeProbe());
    expect(state.supervision).toEqual({ supervised: false, restart: "available" });
  });

  it("docker supervision is honest null with restart available", () => {
    const state = detect({ INVOCATION_ID: "abc" }, makeProbe({ exists: { "/.dockerenv": true } }));
    expect(state.supervision).toEqual({ supervised: null, restart: "available" });
  });

  it("coolify is supervised true with restart available", () => {
    const state = detect({ COOLIFY_URL: "https://x" }, makeProbe());
    expect(state.supervision).toEqual({ supervised: true, restart: "available" });
  });

  it("desktop is unsupervised and restart disabled", () => {
    const state = detect({ SIM_DESKTOP: "1", INVOCATION_ID: "abc" }, makeProbe());
    expect(state.supervision).toEqual({ supervised: false, restart: "disabled" });
  });
});

describe("createNodeFsProbe", () => {
  it("walks up to the pnpm-workspace.yaml root marker", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sim-device-probe-"));
    try {
      fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages: []\n");
      const nested = path.join(root, "packages", "server");
      fs.mkdirSync(nested, { recursive: true });

      const probe = createNodeFsProbe();
      expect(probe.findRoot(nested)).toBe(root);
      expect(probe.findRoot(os.tmpdir())).not.toBe(root);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
