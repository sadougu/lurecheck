#!/usr/bin/env node
import {
  main
} from "./chunk-NHWZ3LTB.mjs";
import "./chunk-TUZEI6R2.mjs";
import "./chunk-46LEDPXT.mjs";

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
