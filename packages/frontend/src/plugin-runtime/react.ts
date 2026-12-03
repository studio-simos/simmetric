// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Plugin runtime facade — React (Phase 241 PLG-02; the mechanism is RESEARCH
// Pattern 1: the Vite plugin emits this module as a chunk at a stable URL).
//
// A plugin build externalizes `react` and rewrites it to
// `/plugin-runtime/react.js`. This module is an EXTRA CHUNK of the host's own
// Vite/Rolldown build, so the browser module registry resolves it to the same
// emitted React chunk the application already imports — one instance, one
// reconciler, one hooks dispatcher.
import * as React from "react";

// The public React named surface, re-exported explicitly. `export *` is the
// obvious spelling but does NOT work here: React's package entry is CommonJS
// (`module.exports = require("./cjs/react.production.js")`) and Rolldown's
// interop emits no bindings for a star re-export of a CJS module — the built
// facade would expose only `default` and `RUNTIME_VERSION`. A separate ESM
// copy of React is exactly what this design forbids, so the list is explicit.
// It tracks React 19.3.1's public API (the `__…_INTERNALS…` keys are
// deliberately not published: the facade must not widen the plugin's reach
// beyond public React). Adding a new public React export is an additive edit
// here; no existing binding changes name or meaning.
//
// `@public` (knip): this surface is consumed by plugin chunks at runtime,
// outside this dependency graph, never by an in-repo importer.
/** @public */
export {
  Activity,
  Children,
  Component,
  Fragment,
  Profiler,
  PureComponent,
  StrictMode,
  Suspense,
  act,
  cache,
  cacheSignal,
  captureOwnerStack,
  cloneElement,
  createContext,
  createElement,
  createRef,
  forwardRef,
  isValidElement,
  lazy,
  memo,
  startTransition,
  use,
  useActionState,
  useCallback,
  useContext,
  useDebugValue,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useOptimistic,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  version,
} from "react";

/** @public */
export default React;

/**
 * Machine-readable React pin.
 *
 * @public A plugin build declares the React major it
 * compiled against; a mismatch is rejected plugin-side with the existing
 * degrade-to-absence rule (TB-05 constraint g).
 */
export const RUNTIME_VERSION: string = `react@${React.version}`;
