#!/usr/bin/env node
import {
  main
} from "./chunk-A6HMOH2T.mjs";
import "./chunk-BEXUM3CT.mjs";
import "./chunk-RPNE6FH6.mjs";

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
