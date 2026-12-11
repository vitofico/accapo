import { expect, it } from "vitest";
import { FileTreeController } from "./file-tree-controller.js";
it("Escape followed by a delayed blur changes nothing", () => {
  const controller = new FileTreeController();
  controller.begin("text", "text-id", "/old.typ");
  const token = controller.snapshot()!.token;
  controller.change("/cancelled.typ", token);
  controller.cancel(token);
  expect(controller.take("text", token)).toBeNull();
});
it("Enter consumes the action once before its trailing blur", () => {
  const controller = new FileTreeController();
  controller.begin("binary", "asset-id", "/figure.png");
  const token = controller.snapshot()!.token;
  expect(controller.take("binary", token)?.target).toBe("asset-id");
  expect(controller.take("binary", token)).toBeNull();
});
it("switching folder, asset and subfolder edits cancels only the previous input", () => {
  const controller = new FileTreeController();
  controller.begin("folder", "/chapters", "/new-folder");
  const old = controller.snapshot()!.token;
  controller.begin("binary", "image", "/new-image.png");
  const current = controller.snapshot()!.token;
  controller.cancel(old);
  controller.change("stale", old);
  expect(controller.take("folder", old)).toBeNull();
  expect(controller.snapshot()).toMatchObject({
    kind: "binary",
    value: "/new-image.png",
  });
  controller.begin("subfolder", "/chapters", "notes");
  expect(controller.take("binary", current)).toBeNull();
  expect(controller.snapshot()?.kind).toBe("subfolder");
});
it("viewer transitions refuse both beginning and committing mutations", () => {
  let writable = true;
  const controller = new FileTreeController(() => writable);
  controller.begin("folder", "/old", "/new");
  const token = controller.snapshot()!.token;
  writable = false;
  expect(controller.take("folder", token)).toBeNull();
  controller.begin("binary", "asset", "/new.png");
  expect(controller.snapshot()).toBeNull();
});
