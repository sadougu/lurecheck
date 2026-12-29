#!/usr/bin/env node
import {
  main
} from "./chunk-VSWO4H3J.mjs";
import "./chunk-XNVE5POS.mjs";
import "./chunk-ISTV4CFF.mjs";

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
