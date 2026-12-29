#!/usr/bin/env node
import {
  main
} from "./chunk-MRZ6ORIK.mjs";
import "./chunk-ZYMW7A7N.mjs";
import "./chunk-GSZSHWAG.mjs";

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
