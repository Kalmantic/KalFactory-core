// Runs only inside the isolated iframe/WebView; bundle before embedding in native apps.
export function editorRuntime() {
  const editor = document.getElementById("editor")!;
  const toolbar = document.getElementById("toolbar")!;
  const linkForm = document.getElementById("link-form")!;
  const linkUrl = document.getElementById("link-url") as HTMLInputElement;
  let savedRange: Range | null = null;
  let emitted = "",
    composing = false,
    readOnly = true;
  function send(data: unknown) {
    const bridge = (
      window as unknown as { ReactNativeWebView?: { postMessage(value: string): void } }
    ).ReactNativeWebView;
    // React Native's bridge takes a single string; it is not Window.postMessage.
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    if (bridge) bridge.postMessage(JSON.stringify(data));
    else window.parent.postMessage(data, "*");
  }
  const escape = (text: string) => text.replace(/([\\`*_[\]<>])/g, "\\$1");
  function serialize(node: Node, listDepth = 0): string {
    const plainText = node.textContent ?? "";
    if (node.nodeType === Node.TEXT_NODE) return escape(plainText);
    if (!(node instanceof HTMLElement)) return "";
    const content = () =>
      Array.from(node.childNodes)
        .map((child) => serialize(child, listDepth))
        .join("");
    const tag = node.tagName.toLowerCase();
    if (["script", "style", "img"].includes(tag)) return "";
    if (tag === "br") return "\n";
    if (tag === "pre") {
      const code = plainText;
      const fence = "`".repeat(
        Array.from(code.matchAll(/`+/g)).reduce(
          (length, match) => Math.max(length, match[0].length + 1),
          3,
        ),
      );
      return `\n\n${fence}\n${code.replace(/\n$/, "")}\n${fence}\n\n`;
    }
    if (tag === "code") return `\`${plainText.replace(/`/g, "\\`")}\``;
    if (["strong", "b"].includes(tag)) return `**${content()}**`;
    if (["em", "i"].includes(tag)) return `*${content()}*`;
    if (tag === "a") {
      const href = node.getAttribute("href") ?? "";
      return /^(https?:|mailto:)/i.test(href)
        ? `[${content()}](${href.replace(/[()\s]/g, (character) => encodeURIComponent(character))})`
        : content();
    }
    if (/^h[1-6]$/.test(tag)) return `\n\n${"#".repeat(Number(tag[1]))} ${content()}\n\n`;
    if (["ul", "ol"].includes(tag)) {
      const items = Array.from(node.children).filter((child) => child.tagName === "LI");
      return (
        "\n" +
        items
          .map((item, index) => {
            const text = Array.from(item.childNodes)
              .map((child) => serialize(child, listDepth + 1))
              .join("")
              .trim();
            return `${"  ".repeat(listDepth)}${tag === "ol" ? `${index + 1}.` : "-"} ${text}`;
          })
          .join("\n") +
        "\n\n"
      );
    }
    if (tag === "blockquote")
      return (
        "\n\n" +
        content()
          .trim()
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n") +
        "\n\n"
      );
    if (tag === "hr") return "\n\n---\n\n";
    if (["p", "div"].includes(tag)) return `${content()}\n\n`;
    return content();
  }
  function change() {
    if (readOnly || composing) return;
    emitted = Array.from(editor.childNodes)
      .map((node) => serialize(node))
      .join("")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    send({ type: "change", value: emitted });
  }
  function receive(data: unknown) {
    if (!data || typeof data !== "object" || !("type" in data) || data.type !== "value") return;
    if (
      !("value" in data) ||
      !("html" in data) ||
      !("readOnly" in data) ||
      !("colors" in data) ||
      typeof data.value !== "string" ||
      typeof data.html !== "string" ||
      typeof data.readOnly !== "boolean" ||
      !data.colors ||
      typeof data.colors !== "object"
    )
      return;
    const input = {
      value: data.value,
      html: data.html,
      readOnly: data.readOnly,
      colors: data.colors as Record<string, string>,
      replace: "replace" in data && data.replace === true,
    };
    if (input.replace) {
      editor.innerHTML = input.html;
      emitted = input.value;
    }
    readOnly = input.readOnly;
    editor.contentEditable = String(!readOnly);
    toolbar.hidden = readOnly;
    [
      "foreground",
      "foregroundMuted",
      "surface0",
      "surface1",
      "border",
      "accent",
      "accentForeground",
    ].forEach((key) => {
      document.documentElement.style.setProperty(
        `--${key}`,
        input.colors[key] ?? input.colors.foreground ?? "currentColor",
      );
    });
  }
  (window as unknown as { receiveInstructions(data: unknown): void }).receiveInstructions = receive;
  window.addEventListener("message", (event) => {
    if (event.source === window.parent) receive(event.data);
  });
  editor.addEventListener("input", change);
  editor.addEventListener("compositionstart", () => {
    composing = true;
  });
  editor.addEventListener("compositionend", () => {
    composing = false;
    change();
  });
  editor.addEventListener("paste", (event) => {
    event.preventDefault();
    document.execCommand("insertText", false, event.clipboardData?.getData("text/plain") ?? "");
  });
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest("a");
    if (!link) return;
    event.preventDefault();
    if (readOnly) send({ type: "open_link", url: link.getAttribute("href") });
  });
  toolbar.addEventListener("mousedown", (event) => {
    if ((event.target as Element)?.closest("button")) event.preventDefault();
  });
  toolbar.addEventListener("click", (event) => {
    const button = (event.target as Element).closest("button");
    if (!button) return;
    const command = button.dataset.command;
    if (command === "link") {
      const selection = window.getSelection();
      savedRange = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
      linkForm.hidden = false;
      linkUrl.focus();
      return;
    }
    if (command) {
      editor.focus();
      document.execCommand(command, false, button.dataset.value);
      change();
    }
  });
  document.getElementById("apply-link")!.addEventListener("click", (event) => {
    event.preventDefault();
    if (!/^(https?:\/\/|mailto:)/i.test(linkUrl.value)) {
      linkUrl.setCustomValidity("Use an https, http or mailto link.");
      linkUrl.reportValidity();
      return;
    }
    linkUrl.setCustomValidity("");
    editor.focus();
    if (savedRange) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(savedRange);
    }
    document.execCommand("createLink", false, linkUrl.value);
    linkForm.hidden = true;
    linkUrl.value = "";
    change();
  });
  document.getElementById("cancel-link")!.addEventListener("click", () => {
    linkForm.hidden = true;
    editor.focus();
  });
  send({ type: "ready" });
}

editorRuntime();
