import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import * as api from "../api";
import AddMachine from "./AddMachine";

const FP = "AB12CD34".repeat(8);
vi.mock("../api", () => ({
  hubProbeHost: vi.fn(async () => ({ fingerprint: "AB12CD34".repeat(8), host: null })),
  hubAddHost: vi.fn(async () => null),
}));

it("adds nothing until the pasted fingerprint is whole and matches, then pins the address that was read", async () => {
  const done = vi.fn();
  const { container } = render(<AddMachine names={[]} again={{ name: "nas", url: "https://nas.local:7878", fingerprint: "00".repeat(32), pin: true }} tell={vi.fn()} onCancel={vi.fn()} onDone={done} />);
  fireEvent.change(screen.getByLabelText("Token"), { target: { value: "invented-token" } });
  expect(container.innerHTML).not.toContain("invented-token");
  // The pinned bar ignores presses for 700 ms after it appeared.
  const armed = () => new Promise((r) => setTimeout(r, 750));
  await armed();
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  const box = await screen.findByLabelText("Fingerprint");
  const add = screen.getByRole("button", { name: "Add machine" });
  for (const wrong of [FP.slice(0, -2), "00".repeat(32)]) {
    fireEvent.change(box, { target: { value: wrong } });
    expect(add).toBeDisabled();
    fireEvent.submit(box.closest("form")!);
  }
  // Longer than the whole one is still not it.
  fireEvent.change(box, { target: { value: FP + "AB" } });
  expect(add).toBeDisabled();
  expect(api.hubAddHost).not.toHaveBeenCalled();
  fireEvent.change(box, { target: { value: FP.replace(/(..)(?!$)/g, "$1:") } });
  await armed();
  fireEvent.click(add);
  await waitFor(() => expect(done).toHaveBeenCalledWith(expect.objectContaining({ name: "nas" })));
  expect(api.hubAddHost).toHaveBeenCalledWith("nas", "https://nas.local:7878", "invented-token", FP, true);
});
