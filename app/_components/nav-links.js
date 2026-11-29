"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", key: "home", match: (p) => p === "/" },
  { href: "/sites", key: "sites", match: (p) => p === "/sites" || p.startsWith("/site/") || p === "/lookup" },
  { href: "/how-we-check", key: "howWeCheck", match: (p) => p === "/how-we-check" },
  { href: "/badge", key: "badge", match: (p) => p === "/badge" },
  { href: "/developers", key: "developers", match: (p) => p === "/developers" },
  { href: "/report-mistake", key: "reportMistake", match: (p) => p === "/report-mistake" },
];

// Main navigation; marks the current section for assistive technology.
// Labels come from the server in the visitor's language.
export function NavLinks({ labels }) {
  const pathname = usePathname() ?? "/";
  return LINKS.map(({ href, key, match }) => (
    <Link key={href} href={href} aria-current={match(pathname) ? "page" : undefined}>{labels[key]}</Link>
  ));
}
