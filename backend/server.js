import "dotenv/config";
import express from "express";
import cors from "cors";
import mysql from "mysql2/promise";
import { getBinDays } from "./utils.js";
import postcodes from "./postcodes.json" with { type: "json" };
import dayjs from "dayjs";
const app = express();

app.use(cors()); // allow your frontend to talk to this API
app.use(express.json());

const pool = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "binny",
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
});

async function fetchBinsFromDB(uprn, binKeys) {
  if (binKeys.length === 0) return [];

  // Constructing a query like:
  // SELECT * FROM BinDay WHERE uprn = $1 AND ((date = $2 AND type = $3) OR (date = $4 AND type = $5) ...)

  const values = [uprn];
  const conditions = [];

  binKeys.forEach((item, index) => {
    const dateIdx = values.length + 1;
    const typeIdx = values.length + 2;
    conditions.push(`(date = $${dateIdx} AND type = $${typeIdx})`);
    values.push(item.date, item.type);
  });

  const query = `
    SELECT * FROM PropertyBinDay 
    WHERE uprn = $1 AND (${conditions.join(" OR ")})
  `;

  // const { rows } = await pool.query(query, values);
  // return rows;
}

app.get("/", (req, res) => {
  res.json({ message: "Welcome to the Binny API" });
});

app.get("/users", async (req, res) => {
  try {
    // Select only non-sensitive columns; avoid returning password
    const [rows] = await pool.query(
      "SELECT userID, username, UPRN FROM `User`",
    );

    return res.status(200).json(rows);

    // TODO: for later use
    // return res.status(200).json({
    //   recordCount: rows.length,
    //   users: rows,
    // });
  } catch (error) {
    console.error("Failed to fetch users:", error);
    return res.status(500).json({
      message: "Internal server error",
    });
  }
});

app.get("/properties", async (req, res) => {
  try {
    // Select only non-sensitive columns; avoid returning password
    const [rows] = await pool.query(
      "SELECT UPRN, addressOne, addressTwo, city, postcode FROM `Property`",
    );

    return res.status(200).json(rows);

    // TODO: for later use
    // return res.status(200).json({
    //   recordCount: rows.length,
    //   users: rows,
    // });
  } catch (error) {
    console.error("Failed to fetch users:", error);
    return res.status(500).json({
      message: "Internal server error",
    });
  }
});

app.get("/property-bin-days", async (req, res) => {
  try {
    // Select only non-sensitive columns; avoid returning password
    const [rows] = await pool.query(
      "SELECT UPRN, date, binType, takenOut, updatedBy, notes FROM `PropertyBinDay`",
    );

    return res.status(200).json(rows);

    // TODO: for later use
    // return res.status(200).json({
    //   recordCount: rows.length,
    //   users: rows,
    // });
  } catch (error) {
    console.error("Failed to fetch users:", error);
    return res.status(500).json({
      message: "Internal server error",
    });
  }
});

app.get("/addresses", (req, res) => {
  const { postcode } = req.query;

  if (!postcode) {
    return res.status(400).json({
      message: "Missing required query parameter: postcode",
    });
  }

  // TODO: add postcode regex validation

  const addresses = postcodes[postcode] ?? [];

  if (addresses.length <= 0) {
    return res.status(404).json({
      message: "No addresses found for this postcode",
    });
  }

  return res.status(200).json(addresses);
});

// GET /api/bins?postcode=LS11UR&house=10
app.get("/bins", async (req, res) => {
  const { postcode, houseNumber, uprn } = req.query;

  if (!postcode) {
    return res.status(400).json({
      message: "Missing required query parameter: postcode",
    });
  }

  if (!houseNumber) {
    return res.status(400).json({
      message: "Missing required query parameter: house number",
    });
  }

  if (!uprn) {
    return res.status(400).json({
      message: "Missing required query parameter: UPRN",
    });
  }

  const binData = (await getBinDays(postcode, houseNumber, uprn)) ?? [];

  if (binData.length <= 0) {
    return res.status(404).json({
      message: "Couldn't find any bins for this address.",
    });
  }

  // fetch bin state data from DB
  let enrichedBins = binData;
  try {
    // get all date/type pairs from the scraper
    const binKeys = binData.map((binDay) => ({
      date: binDay.date,
      type: binDay.type,
    }));

    // query your database in batch
    const binDayDatabaseRecords = await fetchBinsFromDB(uprn, binKeys);

    // lookup map using a composite key [date_type]
    const statusMap = new Map();
    binDayDatabaseRecords.forEach((record) => {
      const key = `${record.date}_${record.type}`;
      statusMap.set(key, record);
    });

    // merge the database states into web scraped bin day data
    enrichedBins = binData.map((bin) => {
      const key = `${bin.date}_${bin.type}`;
      const binDayDatabaseRecord = statusMap.get(key);

      return {
        ...bin,
        takenOut: binDayDatabaseRecord ? binDayDatabaseRecord.takenOut : false, // default to false if not found
        notes: binDayDatabaseRecord ? binDayDatabaseRecord.notes : null,
      };
    });
  } catch (dbError) {
    console.error("Failed to fetch bin statuses from database:", dbError);
  }

  return res.status(200).json({
    houseNumber: houseNumber,
    postcode: postcode.toUpperCase(),
    uprn: uprn,
    retrievedAt: dayjs().toISOString(),
    bins: enrichedBins,
  });

  // try {
  //   const binData = {
  //     houseNumber: houseNumber,
  //     postcode: postcode.toUpperCase(),
  //     uprn: uprn,
  //     retrievedAt: new Date().toISOString(),
  //     bins: binData,
  //   };

  //   // Send the clean JSON object straight to the frontend
  //   return res.status(200).json({
  //     success: true,
  //     data: binData,
  //   });
  // } catch (error) {
  //   console.error("Error fetching bin data:", error);
  //   return res.status(500).json({
  //     success: false,
  //     error: "Failed to retrieve bin collection data for this location.",
  //   });
  // }
});

app.patch("/bins", async (req, res) => {
  const { uprn, date, type, takenOut, notes } = req.body;

  if (!uprn || !date || !type) {
    return res.status(400).json({
      message:
        "Missing required identifiers: uprn, date, and type are required.",
    });
  }

  try {
    const insertValues = [uprn, date, type, takenOut ?? false, notes ?? null];

    // build dynamic UPDATE SET clauses for partial updates (if record already exists)
    const updateClauses = [];
    const updateValues = [];
    let paramIndex = 6; // $1 through $5 are used by the INSERT statement above

    if (takenOut !== undefined) {
      updateClauses.push(`takenOut = $${paramIndex++}`);
      updateValues.push(takenOut);
    }

    if (notes !== undefined) {
      updateClauses.push(`notes = $${paramIndex++}`);
      updateValues.push(notes);
    }

    // fallback if nothing specific was sent to update, but they hit the endpoint
    const updateSql =
      updateClauses.length > 0
        ? `DO UPDATE SET ${updateClauses.join(", ")}`
        : `DO NOTHING`;

    const query = `
      INSERT INTO BinDay (uprn, date, type, takenOut, notes)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (uprn, date, type) 
      ${updateSql}
      RETURNING uprn, date, type;
    `;

    const allValues = [...insertValues, ...updateValues];

    // const { rows } = await pool.query(query, allValues);

    return res.status(200).json({
      success: true,
      recordId: rows[0], // Returns { uprn, date, type }
    });
  } catch (error) {
    console.error("Failed to update bin status:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
});

const PORT = 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
