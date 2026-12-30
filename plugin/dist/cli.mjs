#!/usr/bin/env node
import {
  main
} from "./chunk-KCMJQSN5.mjs";
import "./chunk-BTWOALUM.mjs";
import "./chunk-6PZNSWA2.mjs";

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
