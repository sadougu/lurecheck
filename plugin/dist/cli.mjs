#!/usr/bin/env node
import {
  main
} from "./chunk-PTAVJ4OX.mjs";
import "./chunk-QW6LEA7P.mjs";
import "./chunk-QC7HEIAR.mjs";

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
