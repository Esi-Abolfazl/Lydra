import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import AddAccount from "./AddAccount";

function setup(onAdd = vi.fn().mockResolvedValue(null)) {
  const onDone = vi.fn();
  render(<AddAccount names={["Work", "Home"]} onAdd={onAdd} onDone={onDone} />);
  const input = screen.getByLabelText("Name");
  const type = (v: string) => fireEvent.change(input, { target: { value: v } });
  return { onAdd, onDone, type };
}

const save = () => screen.getByRole("button", { name: "Add account" });

describe("AddAccount", () => {
  it("starts empty with Add disabled and no error shown yet", () => {
    setup();
    expect(save()).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refuses a blank name", () => {
    const { type } = setup();
    type("   ");
    expect(save()).toBeDisabled();
  });

  it("refuses more than 32 characters and accepts exactly 32", () => {
    const { type } = setup();
    type("x".repeat(33));
    expect(save()).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Use 32 characters or fewer.");
    type("x".repeat(32));
    expect(save()).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refuses a name that exists, ignoring case and spaces", () => {
    const { type } = setup();
    for (const dup of ["work", "  HOME "]) {
      type(dup);
      expect(save()).toBeDisabled();
      expect(screen.getByRole("alert")).toHaveTextContent("An account with this name already exists.");
    }
    type("Client");
    expect(save()).toBeEnabled();
  });

  it("adds with the trimmed name, then closes", async () => {
    const { onAdd, onDone, type } = setup();
    type("  Client  ");
    fireEvent.click(save());
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("Client", false));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it("Enter adds too", async () => {
    const { onAdd, type } = setup();
    type("Client");
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter" });
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("Client", false));
  });

  it("stays open and shows the backend's line when adding fails, then can try again", async () => {
    const onAdd = vi.fn().mockResolvedValueOnce("Disk is full.").mockResolvedValue(null);
    const { onDone, type } = setup(onAdd);
    type("Client");
    fireEvent.click(save());
    expect(await screen.findByText("Disk is full.")).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    type("Client 2");
    expect(screen.queryByText("Disk is full.")).toBeNull();
    fireEvent.click(save());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it("Cancel closes without adding", () => {
    const { onAdd, onDone } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onDone).toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("can switch to Gemini CLI and passes kind gemini", async () => {
    const { onAdd, onDone, type } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Gemini CLI" }));
    type("Gemini Work");
    fireEvent.click(save());
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("Gemini Work", false, "gemini"));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it("can switch to Antigravity and passes defaultAntigravityFree choice", async () => {
    const onAdd = vi.fn().mockResolvedValue(null);
    const onDone = vi.fn();
    render(<AddAccount names={["Work"]} defaultAntigravityFree onAdd={onAdd} onDone={onDone} />);
    fireEvent.click(screen.getByRole("button", { name: "Antigravity" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "My Agy" } });
    fireEvent.click(save());
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("My Agy", true, "antigravity"));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });
});
