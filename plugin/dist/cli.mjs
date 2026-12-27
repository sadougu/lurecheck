#!/usr/bin/env node
import {
  main
} from "./chunk-ULNRHFHR.mjs";
import "./chunk-XCCVH3TJ.mjs";
import "./chunk-NVJAC4RJ.mjs";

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
