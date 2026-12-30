#!/usr/bin/env node
import {
  main
} from "./chunk-L2K3IN3Q.mjs";
import "./chunk-HY3IESKK.mjs";
import "./chunk-P6VJYRFP.mjs";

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
