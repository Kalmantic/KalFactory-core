import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ensureWatchFiles } from "./watch-files.js";

function write(root: string, relative: string, contents: string): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

const PACKAGE = {
  name: "kalfactory-app",
  private: true,
  scripts: { dev: "next dev", build: "next build" },
  dependencies: {
    next: "15.5.9",
    react: "19.2.3",
    "react-dom": "19.2.3",
  },
  devDependencies: {
    "@tailwindcss/postcss": "4.1.18",
    tailwindcss: "4.1.18",
    typescript: "5.9.3",
    "@types/react": "19.2.7",
    "@types/node": "22.19.2",
  },
};

/** A Next.js app with Tailwind and a shadcn-style button, ready for the first page. */
export function scaffoldApp(root: string, title: string): void {
  write(root, "package.json", `${JSON.stringify(PACKAGE, null, 2)}\n`);
  write(root, ".gitignore", "node_modules\n.next\n.kalfactory\n.factory\n");
  write(
    root,
    "tsconfig.json",
    `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2017",
          lib: ["dom", "dom.iterable", "esnext"],
          allowJs: true,
          skipLibCheck: true,
          strict: true,
          noEmit: true,
          module: "esnext",
          moduleResolution: "bundler",
          jsx: "preserve",
          incremental: true,
          plugins: [{ name: "next" }],
          paths: { "@/*": ["./*"] },
        },
        include: ["next-env.d.ts", "**/*.ts", "**/*.tsx"],
        exclude: ["node_modules"],
      },
      null,
      2,
    )}\n`,
  );
  write(
    root,
    "postcss.config.mjs",
    'export default { plugins: { "@tailwindcss/postcss": {} } };\n',
  );
  write(root, "app/globals.css", '@import "tailwindcss";\n');
  write(
    root,
    "app/error.tsx",
    `"use client";
export default function Error() {
  return <main className="p-8"><h1>The app hit an error.</h1><p>The team is fixing it.</p></main>;
}
`,
  );
  write(
    root,
    "app/not-found.tsx",
    `export default function NotFound() {
  return <main className="p-8"><h1>That page is not here.</h1></main>;
}
`,
  );
  write(
    root,
    "components/ui/button.tsx",
    `import type { ButtonHTMLAttributes } from "react";

export function Button({ className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={"inline-flex h-10 items-center rounded-md bg-neutral-900 px-4 text-sm text-white " + className}
      {...props}
    />
  );
}
`,
  );
  write(
    root,
    "app/layout.tsx",
    `import "./globals.css";
import type { ReactNode } from "react";
import { SelectBridge } from "../components/select-bridge";
import { FactoryWatch } from "../components/factory-watch";

export const metadata = { title: ${JSON.stringify(title)} };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <SelectBridge />
        <FactoryWatch />
      </body>
    </html>
  );
}
`,
  );
  write(
    root,
    "components/select-bridge.tsx",
    `"use client";
import { useEffect } from "react";

/** Lets the preview say which element the person clicked. */
export function SelectBridge() {
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.data !== "kalfactory-select") return;
      document.body.style.cursor = "crosshair";
      const pick = (click: MouseEvent) => {
        click.preventDefault();
        const node = click.target;
        const label = node instanceof HTMLElement ? node.innerText.trim().slice(0, 80) : "";
        window.parent.postMessage({ type: "kalfactory-picked", label }, "*");
        document.body.style.cursor = "";
        document.removeEventListener("click", pick, true);
      };
      document.addEventListener("click", pick, true);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  return null;
}
`,
  );
  write(
    root,
    "app/page.tsx",
    `export default function Page() {
  return <main className="p-8"><h1>${title}</h1></main>;
}
`,
  );
  write(
    root,
    "README.md",
    `# ${title}\n\nMade with KalFactory R Edition. This folder stays on this machine.\n`,
  );
  ensureWatchFiles(root);
}
