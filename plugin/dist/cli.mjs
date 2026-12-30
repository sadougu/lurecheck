#!/usr/bin/env node
import {
  main
} from "./chunk-7ATLJKGB.mjs";
import "./chunk-PDQZIYIR.mjs";
import "./chunk-ELWKB6DJ.mjs";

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
