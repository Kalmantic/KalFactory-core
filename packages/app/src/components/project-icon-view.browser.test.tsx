import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectIconView } from "./project-icon-view";
import { SidebarAgentListSkeleton } from "./sidebar-agent-list-skeleton";

const mounted: Array<{ root: Root; container: HTMLDivElement }> = [];
const ICON_TEXT_STYLE = { fontSize: 12 } as const;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function mount(element: React.ReactNode): HTMLDivElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(element));
  mounted.push({ root, container });
  return container;
}

function renderedIcon(size: number, iconDataUri: string | null): HTMLElement {
  const container = mount(
    <ProjectIconView
      iconDataUri={iconDataUri}
      initial="K"
      projectViewKey="project-k"
      size={size}
      textStyle={ICON_TEXT_STYLE}
    />,
  );
  const icon = container.firstElementChild;
  if (!(icon instanceof HTMLElement)) throw new Error("Project icon did not render");
  return icon;
}

afterEach(() => {
  for (const item of mounted.splice(0)) {
    act(() => item.root.unmount());
    item.container.remove();
  }
});

describe("project icon geometry", () => {
  it.each([16, 28, 40])("renders the generated %ipx initial with square corners", (size) => {
    const icon = renderedIcon(size, null);
    const style = getComputedStyle(icon);

    expect(icon.textContent).toBe("K");
    expect(style.width).toBe(`${size}px`);
    expect(style.height).toBe(`${size}px`);
    expect(style.borderRadius).toBe("0px");
  });

  it("does not clip or round an uploaded image", () => {
    const icon = renderedIcon(
      40,
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/gS8AAAAASUVORK5CYII=",
    );
    expect(icon.querySelector("img")).not.toBeNull();
    expect(getComputedStyle(icon).borderRadius).toBe("0px");
    expect(getComputedStyle(icon).width).toBe("40px");
    expect(getComputedStyle(icon).height).toBe("40px");
  });

  it("gives the sidebar loading icon the same square silhouette", () => {
    const container = mount(<SidebarAgentListSkeleton />);
    const section = container.firstElementChild?.firstElementChild;
    const header = section?.firstElementChild;
    const icon = header?.children.item(1);
    if (!(icon instanceof HTMLElement)) throw new Error("Sidebar loading icon did not render");

    const style = getComputedStyle(icon);
    expect(style.width).toBe("16px");
    expect(style.height).toBe("16px");
    expect(style.borderRadius).toBe("0px");
  });
});
