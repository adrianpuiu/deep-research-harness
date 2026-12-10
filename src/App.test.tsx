// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import App from "./App";

// jsdom ships no ResizeObserver; react-resizable-panels constructs one when
// the panel group mounts, so stub the observer (no-op) for the test DOM.
if (typeof globalThis.ResizeObserver === "undefined") {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver =
    ResizeObserverStub as unknown as typeof ResizeObserver;
}

// RTL auto-cleanup only runs when a global afterEach exists; this project has
// vitest globals off (server tests import from "vitest"), so clean up explicitly.
afterEach(cleanup);

describe("App shell", () => {
  it("renders the header: title plus the three session controls", () => {
    render(<App />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Deep Research" })
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "New research" })).toBeDefined();
    expect(screen.getByRole("button", { name: "History" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Reset session" })).toBeDefined();
  });

  it("renders the live chat panel on the left of the report panel empty state", () => {
    render(<App />);

    const chat = screen.getByText("Ask a research question to begin.");
    const report = screen.getByText("Report artifacts appear once research begins.");

    // Layout contract: chat panel comes before the report panel in the DOM.
    expect(chat.compareDocumentPosition(report)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
  });

  it("renders the report panel heading before any research starts", () => {
    render(<App />);

    expect(
      screen.getByRole("heading", { level: 2, name: "Report" })
    ).toBeDefined();
  });

  it("renders the chat composer: message input and send button", () => {
    render(<App />);

    expect(screen.getByRole("textbox", { name: "Message" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Send" })).toBeDefined();
  });
});
