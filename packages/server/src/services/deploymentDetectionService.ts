// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-01, D-01/D-02/D-08) — deployment detection and the honest
 * editor-availability / supervision matrix.
 *
 * Pure, probe-injected by design: every filesystem and environment read goes
 * through `FsProbe` / `DetectInput.env`, so the unit matrix never touches the
 * real filesystem and a throwing probe degrades to "absent / false / null"
 * (detection never throws). Deterministic order:
 * desktop > coolify > docker > host-native.
 */

import fs from "node:fs";
import path from "node:path";

export type DeploymentMode = "host-native" | "docker" | "coolify" | "desktop";

export type EditorUnavailableReason =
  | "no_root_marker"
  | "no_env_file"
  | "env_symlink"
  | "not_writable"
  | "container_deployment"
  | "coolify_deployment"
  | "desktop_packaged";

export interface FsProbe {
  exists(path: string): boolean;
  readText(path: string): string | null;
  lstat(path: string): { isFile: boolean; isSymbolicLink: boolean } | null;
  access(path: string): boolean;
  findRoot(fromDir: string): string | null;
}

export interface DetectInput {
  env: Record<string, string | undefined>;
  fromDir: string;
  fs: FsProbe;
}

export interface DeploymentEditor {
  writable: boolean;
  reason?: EditorUnavailableReason;
  fileName?: string;
}

export interface DeploymentSupervision {
  supervised: boolean | null;
  restart: "available" | "disabled";
}

export interface DeploymentState {
  mode: DeploymentMode;
  editor: DeploymentEditor;
  supervision: DeploymentSupervision;
}

/** Root marker file for host-native checkouts (mirrors shared `loadEnv`). */
const REPO_ROOT_MARKER = "pnpm-workspace.yaml";
/** Editor fileName is the basename only — absolute paths never leave the server. */
const ENV_FILE_NAME = ".env";
const DOCKER_CGROUP_PATTERN = /docker|containerd|kubepods|podman/;

// Every probe call is wrapped: a throwing probe means "absent / false / null".
function safeExists(probe: FsProbe, target: string): boolean {
  try {
    return probe.exists(target) === true;
  } catch {
    return false;
  }
}

function safeReadText(probe: FsProbe, target: string): string | null {
  try {
    const value = probe.readText(target);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function safeLstat(
  probe: FsProbe,
  target: string,
): { isFile: boolean; isSymbolicLink: boolean } | null {
  try {
    const stat = probe.lstat(target);
    if (stat === null || typeof stat !== "object") return null;
    return { isFile: stat.isFile === true, isSymbolicLink: stat.isSymbolicLink === true };
  } catch {
    return null;
  }
}

function safeAccess(probe: FsProbe, target: string): boolean {
  try {
    return probe.access(target) === true;
  } catch {
    return false;
  }
}

function safeFindRoot(probe: FsProbe, fromDir: string): string | null {
  try {
    const root = probe.findRoot(fromDir);
    return typeof root === "string" && root.length > 0 ? root : null;
  } catch {
    return null;
  }
}

function hostNativeEditor(input: DetectInput): DeploymentEditor {
  const root = safeFindRoot(input.fs, input.fromDir);
  if (root === null) return { writable: false, reason: "no_root_marker" };
  const envPath = path.join(root, ENV_FILE_NAME);
  const stat = safeLstat(input.fs, envPath);
  if (stat === null) return { writable: false, reason: "no_env_file" };
  if (stat.isSymbolicLink) return { writable: false, reason: "env_symlink" };
  if (!stat.isFile) return { writable: false, reason: "not_writable" };
  if (!safeAccess(input.fs, envPath)) return { writable: false, reason: "not_writable" };
  return { writable: true, fileName: ENV_FILE_NAME };
}

export function detectDeployment(input: DetectInput): DeploymentState {
  const env = input.env;
  const probe = input.fs;

  // (1) desktop — the Tauri shell is the single source of the marker.
  if (env["SIM_DESKTOP"] === "1") {
    return {
      mode: "desktop",
      editor: { writable: false, reason: "desktop_packaged" },
      supervision: { supervised: false, restart: "disabled" },
    };
  }

  // (2) coolify — any platform-injected COOLIFY_* namespace key.
  if (Object.keys(env).some((key) => key.startsWith("COOLIFY_"))) {
    return {
      mode: "coolify",
      editor: { writable: false, reason: "coolify_deployment" },
      supervision: { supervised: true, restart: "available" },
    };
  }

  // (3) docker — container markers or cgroup evidence (pid-1 fallback).
  const cgroup =
    safeReadText(probe, "/proc/self/cgroup") ?? safeReadText(probe, "/proc/1/cgroup") ?? "";
  const containerMarker =
    safeExists(probe, "/.dockerenv") ||
    safeExists(probe, "/.containerenv") ||
    DOCKER_CGROUP_PATTERN.test(cgroup);
  if (containerMarker) {
    return {
      mode: "docker",
      editor: { writable: false, reason: "container_deployment" },
      supervision: { supervised: null, restart: "available" },
    };
  }

  // (4) host-native — availability recomputed on every request (D-02).
  const supervised =
    env["INVOCATION_ID"] !== undefined || env["SUPERVISOR_ENABLED"] !== undefined;
  return {
    mode: "host-native",
    editor: hostNativeEditor(input),
    supervision: { supervised, restart: "available" },
  };
}

export function createNodeFsProbe(): FsProbe {
  const exists = (target: string): boolean => {
    try {
      return fs.existsSync(target);
    } catch {
      return false;
    }
  };

  return {
    exists,
    readText(target) {
      try {
        return fs.readFileSync(target, "utf-8");
      } catch {
        return null;
      }
    },
    lstat(target) {
      try {
        const stat = fs.lstatSync(target);
        return { isFile: stat.isFile(), isSymbolicLink: stat.isSymbolicLink() };
      } catch {
        return null;
      }
    },
    access(target) {
      try {
        fs.accessSync(target, fs.constants.R_OK | fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    },
    findRoot(fromDir) {
      try {
        let current = path.resolve(fromDir);
        while (true) {
          if (exists(path.join(current, REPO_ROOT_MARKER))) return current;
          const parent = path.dirname(current);
          if (parent === current) return null;
          current = parent;
        }
      } catch {
        return null;
      }
    },
  };
}
