#!/usr/bin/env node
import {
  main
} from "./chunk-BBTPQ4NA.mjs";
import "./chunk-3OIO4ZJY.mjs";
import "./chunk-BXBVND4G.mjs";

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
