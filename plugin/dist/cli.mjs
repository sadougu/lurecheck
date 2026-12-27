#!/usr/bin/env node
import {
  main
} from "./chunk-IVFCGZKL.mjs";
import "./chunk-OBMFUDUU.mjs";
import "./chunk-X2OEKEQJ.mjs";

// src/bin.ts
main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err) => {
    console.error(`lurecheck: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
);
