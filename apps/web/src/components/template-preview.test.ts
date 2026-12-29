import { it, expect } from "vitest";
import {
  personalizeTemplate,
  universeTemplate,
  templateCategory,
} from "./template-preview.js";
import { findTemplate, type ProjectTemplate } from "../templates/index.js";
it("personalizes exactly the source that will be created and safely quotes Typst strings", () => {
  const template: ProjectTemplate = {
    id: "article",
    name: "Article",
    description: "",
    main: "/main.typ",
    files: [
      {
        path: "/main.typ",
        text: '#show: article.with(title: "Old", author: "Original")',
      },
    ],
  };
  expect(personalizeTemplate(template, "", "")).toBe(template);
  const blank = { ...template, id: "blank", files: [] };
  expect(personalizeTemplate(blank, "Prior title", "Prior author")).toBe(blank);
  const result = personalizeTemplate(template, 'New "Title"', "Vito");
  expect(result.files[0]!.text).toContain('title: "New \\"Title\\""');
  expect(result.files[0]!.text).toContain('author: "Vito"');
  expect(template.files[0]!.text).toContain('title: "Old"');
  expect(result.id).not.toBe(template.id);
  expect(templateCategory(template)).toBe("Reports and research");
});
it("keeps the person's job title when a CV project gets a name", () => {
  const cv = personalizeTemplate(findTemplate("cv")!, "CV 2027", "Ada Example");
  const main = cv.files.find((file) => file.path === cv.main)!.text;
  expect(main).toContain('title: "Numerical Software Engineer"');
  expect(main).toContain('name: "Ada Example"');
  expect(main).toContain('#set document(title: "CV 2027", author: "Ada Example")');
  expect(cv.name).toBe("CV 2027");
});
it("requires exact Universe versions and named entry points without creating a project", () => {
  expect(() => universeTemplate("@preview/report", "template", "")).toThrow(
    "exact reference",
  );
  expect(() => universeTemplate("@preview/report:1.2.3", "bad()", "")).toThrow(
    "function",
  );
  const result = universeTemplate(
    "@preview/report:1.2.3",
    "report",
    "#show: report.with()\nHello",
  );
  expect(result.requiresPackages).toBe(true);
  expect(result.files[0]!.text).toContain(
    '#import "@preview/report:1.2.3": report',
  );
});
