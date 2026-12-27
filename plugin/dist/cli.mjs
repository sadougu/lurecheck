#!/usr/bin/env node
import {
  main
} from "./chunk-CH7E25AS.mjs";
import "./chunk-F3VLQUIF.mjs";
import "./chunk-5XIQFY2J.mjs";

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
