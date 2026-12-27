#!/usr/bin/env node
import {
  main
} from "./chunk-NLYWCECH.mjs";
import "./chunk-6UCQA4TO.mjs";
import "./chunk-5IGZOD23.mjs";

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
