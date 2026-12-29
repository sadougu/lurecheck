#!/usr/bin/env node
import {
  main
} from "./chunk-XQJ4LN2S.mjs";
import "./chunk-H4RNJPDQ.mjs";
import "./chunk-3PNHPDBI.mjs";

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
