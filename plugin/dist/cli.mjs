#!/usr/bin/env node
import {
  main
} from "./chunk-XJNJSSWB.mjs";
import "./chunk-YUY2C3GE.mjs";
import "./chunk-2OAAFG4K.mjs";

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
