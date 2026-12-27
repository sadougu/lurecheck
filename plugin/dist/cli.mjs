#!/usr/bin/env node
import {
  main
} from "./chunk-7RT53FTY.mjs";
import "./chunk-WK6KRD5S.mjs";
import "./chunk-57MUESZK.mjs";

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
