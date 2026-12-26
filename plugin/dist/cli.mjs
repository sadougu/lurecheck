#!/usr/bin/env node
import {
  main
} from "./chunk-4AB222J3.mjs";
import "./chunk-WELNHZFQ.mjs";
import "./chunk-Z3VRQAU5.mjs";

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
