type Child = Node | string | false | null | undefined;
type Props<K extends keyof HTMLElementTagNameMap> = Partial<Omit<HTMLElementTagNameMap[K], "style">> & { style?: Record<string, string> };

export const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, { style, ...props }: Props<K> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), props);
  for (const [name, value] of Object.entries(style ?? {})) element.style.setProperty(name, value);
  element.append(...children.filter((c): c is Node | string => Boolean(c)));
  return element;
}

export const link = (text: string, onclick: () => void) => h("button", { type: "button", className: "link", onclick }, text);
export const swatch = (color: string) => h("i", { className: "swatch", style: { "--color": color } });
