/* Local apps worth installing before a trip: a hand-picked list per country, with a few city
   extras (metro and local-transit apps). Countries not listed get general travel apps.
   TVApps(city, country) returns up to `max` entries of {name, what, tag}. */
(function () {
  const A = (name, tag, what) => ({ name, tag, what });
  const UBER = A('Uber', 'Rides', 'Cars and taxis, paid in the app');
  const BOLT = A('Bolt', 'Rides', 'Cars and scooters, often cheaper than Uber');
  const MAPS = A('Google Maps', 'Maps', 'Walking, transit and offline maps');
  const TRANSLATE = A('Google Translate', 'Language', 'Camera translation for menus and signs');
  const CITYMAPPER = A('Citymapper', 'Transit', 'Live transit routes and departures');

  const COUNTRY = {
    india: [UBER, A('Ola', 'Rides', 'Cabs and autos'), A('Rapido', 'Rides', 'Bike taxis and autos, quick in traffic'),
      A('District', 'Going out', 'Movies, events and dining out, by Zomato'), A('Zomato', 'Food', 'Food delivery and restaurant reviews'),
      A('Swiggy', 'Food', 'Food and grocery delivery (Instamart)'), A('Paytm', 'Pay', 'UPI payments and QR codes at shops'),
      A('PhonePe', 'Pay', 'UPI payments, widely accepted'), A('IRCTC Rail Connect', 'Trains', 'Book Indian Railways tickets')],
    japan: [A('GO', 'Rides', 'Hail and pay for taxis'), A('NAVITIME Japan Travel', 'Transit', 'Train routes, JR Pass aware'),
      A('Suica', 'Transit', 'IC card in your phone wallet for trains and shops'), A('Tabelog', 'Food', 'Japan\'s main restaurant ratings'),
      A('LINE', 'Chat', 'The messaging app everyone uses'), TRANSLATE],
    china: [A('Alipay', 'Pay', 'Pay almost everywhere; links a foreign card'), A('WeChat', 'Pay', 'Chat and WeChat Pay'),
      A('DiDi', 'Rides', 'The main ride-hailing app'), A('Amap', 'Maps', 'Maps that work well in China'), A('Trip.com', 'Travel', 'Trains, flights and hotels'), TRANSLATE],
    norway: [A('Entur', 'Transit', 'Tickets and routes for all Norwegian transport'), A('Vy', 'Trains', 'Trains and buses between cities'),
      A('Yr', 'Weather', 'Norway\'s detailed weather forecasts'), A('Vipps', 'Pay', 'Mobile payments (needs a Norwegian bank)'), UBER, MAPS],
    sweden: [A('SJ', 'Trains', 'Swedish rail tickets'), A('Resrobot', 'Transit', 'Journey planner for all of Sweden'), BOLT, UBER, A('Foodora', 'Food', 'Food delivery'), MAPS],
    finland: [A('VR Matkalla', 'Trains', 'Finnish rail tickets'), A('Wolt', 'Food', 'Food delivery'), BOLT, UBER, MAPS],
    iceland: [A('112 Iceland', 'Safety', 'Emergency app; share your location when hiking'), A('Vedur', 'Weather', 'Icelandic Met Office forecasts and alerts'),
      A('Klappið', 'Transit', 'Strætó bus tickets'), MAPS],
    switzerland: [A('SBB Mobile', 'Trains', 'Swiss trains, buses and boats, one ticket'), A('MeteoSwiss', 'Weather', 'Official forecasts and warnings'),
      A('White Risk', 'Safety', 'Avalanche bulletin, from SLF'), UBER, MAPS],
    austria: [A('ÖBB', 'Trains', 'Austrian rail tickets'), A('Bergfex', 'Ski', 'Snow reports and lift status'), UBER, BOLT, MAPS],
    france: [A('SNCF Connect', 'Trains', 'French rail tickets'), A('G7', 'Rides', 'Licensed taxis'), UBER, BOLT, A('TheFork', 'Food', 'Restaurant bookings with deals'), MAPS],
    germany: [A('DB Navigator', 'Trains', 'Deutsche Bahn tickets and live delays'), A('FREENOW', 'Rides', 'Taxis and cars'), BOLT, A('Lieferando', 'Food', 'Food delivery'), MAPS],
    italy: [A('Trenitalia', 'Trains', 'Italian rail tickets'), A('Italo', 'Trains', 'High-speed trains'), A('FREENOW', 'Rides', 'Taxis and cars'), A('itTaxi', 'Rides', 'Licensed taxis in many cities'), MAPS],
    spain: [A('Renfe', 'Trains', 'Spanish rail tickets'), A('Cabify', 'Rides', 'Cars and taxis'), A('FREENOW', 'Rides', 'Taxis'), A('Glovo', 'Food', 'Delivery of almost anything'), MAPS],
    portugal: [BOLT, UBER, A('CP', 'Trains', 'Comboios de Portugal rail tickets'), A('Glovo', 'Food', 'Food delivery'), A('TheFork', 'Food', 'Restaurant bookings'), MAPS],
    'united kingdom': [CITYMAPPER, A('Trainline', 'Trains', 'UK rail tickets and live times'), UBER, BOLT, A('Deliveroo', 'Food', 'Food delivery'), MAPS],
    'united states': [UBER, A('Lyft', 'Rides', 'Cars, often a cheaper second option'), A('Transit', 'Transit', 'Live departures in most US cities'),
      A('OpenTable', 'Food', 'Restaurant bookings'), A('DoorDash', 'Food', 'Food delivery'), MAPS],
    canada: [UBER, A('Lyft', 'Rides', 'Cars in larger cities'), A('Transit', 'Transit', 'Live departures'), A('WeatherCAN', 'Weather', 'Environment Canada forecasts and alerts'), A('DoorDash', 'Food', 'Food delivery'), MAPS],
    'south africa': [UBER, BOLT, A('Mr D', 'Food', 'Food and grocery delivery'), A('Uber Eats', 'Food', 'Food delivery'), MAPS],
    thailand: [A('Grab', 'Rides', 'Rides and food delivery'), BOLT, A('LINE MAN', 'Food', 'Food delivery'), A('LINE', 'Chat', 'Messaging'), MAPS, TRANSLATE],
    indonesia: [A('Gojek', 'Rides', 'Bikes, cars, food and payments'), A('Grab', 'Rides', 'Rides and food delivery'), MAPS, TRANSLATE],
    singapore: [A('Grab', 'Rides', 'Rides and food delivery'), A('Gojek', 'Rides', 'Rides'), CITYMAPPER, A('foodpanda', 'Food', 'Food delivery'), MAPS],
    'united arab emirates': [A('Careem', 'Rides', 'Rides, food and more'), UBER, A('Talabat', 'Food', 'Food delivery'), A('RTA Dubai', 'Transit', 'Dubai metro, buses and taxis'), MAPS],
  };
  const ALIAS = { usa: 'united states', us: 'united states', 'united states of america': 'united states', america: 'united states',
    uk: 'united kingdom', england: 'united kingdom', scotland: 'united kingdom', britain: 'united kingdom', 'great britain': 'united kingdom',
    uae: 'united arab emirates', 'people\'s republic of china': 'china', bharat: 'india' };
  const CITY = {
    'new delhi': [A('Delhi Metro Rail', 'Transit', 'Official DMRC app: routes, fares, QR tickets')],
    delhi: [A('Delhi Metro Rail', 'Transit', 'Official DMRC app: routes, fares, QR tickets')],
    mumbai: [A('m-Indicator', 'Transit', 'Local train, bus and metro timetables')],
    bengaluru: [A('Namma Yatri', 'Rides', 'Autos with no commission')], bangalore: [A('Namma Yatri', 'Rides', 'Autos with no commission')],
    oslo: [A('Ruter', 'Transit', 'Oslo tickets: metro, tram, bus and ferry')],
    stockholm: [A('SL', 'Transit', 'Stockholm public transport tickets')],
    helsinki: [A('HSL', 'Transit', 'Helsinki public transport tickets')],
    london: [A('TfL Go', 'Transit', 'Tube and bus status from Transport for London')],
    paris: [A('Bonjour RATP', 'Transit', 'Paris metro and bus routes, tickets')],
    lisbon: [A('Carris', 'Transit', 'Lisbon buses and trams')],
    'new york': [CITYMAPPER], 'new york city': [CITYMAPPER],
    'cape town': [A('MyCiTi', 'Transit', 'Cape Town bus routes')],
  };
  const GENERAL = [MAPS, UBER, TRANSLATE, A('XE Currency', 'Money', 'Live exchange rates, works offline'), A('Booking.com', 'Travel', 'Hotels and last-minute stays')];

  const key = s => String(s || '').trim().toLowerCase();
  window.TVApps = function (city, country, max) {
    const c = key(country), list = [];
    const seen = new Set();
    const add = a => { if (a && !seen.has(a.name)) { seen.add(a.name); list.push(a); } };
    (CITY[key(city)] || []).forEach(add);
    const base = COUNTRY[ALIAS[c] || c];
    (base || GENERAL).forEach(add);
    return { apps: list.slice(0, max || 8), general: !base };
  };
})();
