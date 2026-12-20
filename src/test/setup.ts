import "@testing-library/jest-dom/vitest";
import { vi, afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

afterEach(cleanup);

// Tauri runtime APIs are not available in jsdom.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

// jsdom has no ResizeObserver (the Move to menu uses one).
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
