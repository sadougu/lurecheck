#!/usr/bin/env node
import {
  main
} from "./chunk-WK5CK6ZR.mjs";
import "./chunk-23DW3TQ6.mjs";
import "./chunk-3XLI3QFD.mjs";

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
