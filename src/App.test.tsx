import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import App from "./App";

it("shows the app name and sub-name", () => {
  render(<App />);
  expect(screen.getByRole("heading", { name: "Lydra" })).toBeInTheDocument();
  expect(screen.getByText("multi-account sync for Claude")).toBeInTheDocument();
});
