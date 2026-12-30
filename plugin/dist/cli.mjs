#!/usr/bin/env node
import {
  main
} from "./chunk-YR6MAF4Y.mjs";
import "./chunk-NKKD7KY7.mjs";
import "./chunk-B3R5Z33G.mjs";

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
