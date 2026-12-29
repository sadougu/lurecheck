#!/usr/bin/env node
import {
  main
} from "./chunk-DCVOATTP.mjs";
import "./chunk-4N55ZIUQ.mjs";
import "./chunk-X3KUNTJ6.mjs";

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
