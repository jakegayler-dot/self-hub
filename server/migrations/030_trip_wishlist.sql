-- A wish list for trips (Jake, Dec 3, to Ingrid: "add them to the wish list for trips. if there isnt such a thing get andrew to
-- program one in then add it"). A trip idea not booked yet is an expedition of kind 'wishlist': a title, who's going, a rough
-- season or date window (words, not a fixed itinerary), a one-line summary and notes. Booked, its kind becomes trip/expedition/outing.
ALTER TABLE expeditions ADD COLUMN IF NOT EXISTS who_going TEXT;
ALTER TABLE expeditions ADD COLUMN IF NOT EXISTS when_window TEXT;
ALTER TABLE expeditions ADD COLUMN IF NOT EXISTS notes TEXT;
