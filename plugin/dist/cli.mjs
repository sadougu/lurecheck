#!/usr/bin/env node
import {
  main
} from "./chunk-YY7PCASZ.mjs";
import "./chunk-SCS3CDL2.mjs";
import "./chunk-YKBDUFII.mjs";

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
