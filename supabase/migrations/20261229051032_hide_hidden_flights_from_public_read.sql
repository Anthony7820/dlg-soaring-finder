alter policy "flights public read" on public.flights
  using (hidden = false or (select auth.jwt() ->> 'email') = 'anthony7820@gmail.com');
