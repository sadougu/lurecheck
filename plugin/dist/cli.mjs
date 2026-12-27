#!/usr/bin/env node
import {
  main
} from "./chunk-W5SDW6YA.mjs";
import "./chunk-XDQDC2GX.mjs";
import "./chunk-SADLV6X4.mjs";
import "./chunk-NFPQEQCF.mjs";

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
