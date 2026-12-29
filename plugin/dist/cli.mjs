#!/usr/bin/env node
import {
  main
} from "./chunk-BK6RBD2U.mjs";
import "./chunk-SVWHXFFZ.mjs";
import "./chunk-PPENO3W4.mjs";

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
