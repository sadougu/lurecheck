#!/usr/bin/env node
import {
  main
} from "./chunk-LCY7PYSG.mjs";
import "./chunk-KH7I72BN.mjs";
import "./chunk-HN4AOXI3.mjs";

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
