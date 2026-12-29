#!/usr/bin/env node
import {
  main
} from "./chunk-2NU6HQ7H.mjs";
import "./chunk-VT6IPYHN.mjs";
import "./chunk-OA66BSM7.mjs";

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
