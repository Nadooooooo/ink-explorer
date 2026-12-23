import type { IndexHtmlTransformContext } from "vite";

export function explorerToolPrefetchMarker(bundle: NonNullable<IndexHtmlTransformContext["bundle"]>): string;
export function localeScriptsMarker(bundle: NonNullable<IndexHtmlTransformContext["bundle"]>): string;
